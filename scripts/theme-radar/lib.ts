/**
 * 题材雷达 · 纯计算逻辑（无 IO，便于单元测试）
 *
 * 设计文档：docs/sector-prediction-v4.md
 * 口径与研究脚本 scripts/sector-prediction/research-v4/{theme,oos,early,regime}.py 保持一致：
 *   - 交易日序列 = limitUpReasons 有数据的日期
 *   - 连续天数 streak = 截至当日、连续「有涨停」的交易日数
 *   - 延续 = 当日 >=3 家 且 次日 >=3 家
 *   - 新冒头 = 当日 >=3 家 且 前 5 日合计 <=1 家；发酵 = 未来 3 日中至少 2 日 >=2 家
 */

// ===== 常量 =====

/** 不算题材的分组 */
export const EXCLUDED_THEMES: readonly string[] = ['公告', '其他', 'ST板块', 'ST'];
/** 入榜门槛：当日涨停家数 */
export const MIN_ZT = 3;
/** 老题材：连续天数门槛 */
export const AGING_STREAK = 10;
/** 降温：前 5 日峰值门槛 / 今日上限 */
export const COOLING_PEAK = 6;
export const COOLING_MAX_TODAY = 2;
/** 概率表格子最少样本，不足时逐级回退 */
export const MIN_CELL_N = 30;
/** 追涨环境：滚动窗口 / 最少样本 */
export const ENV_WINDOW = 120;
export const ENV_MIN_DAYS = 40;
/** 失准报警：窗口交易日 / 最少样本 / 偏差阈值 */
export const DRIFT_DAYS = 20;
export const DRIFT_MIN_N = 40;
export const DRIFT_GAP = 0.15;

// ===== 类型 =====

export interface LimitUpStock {
  code: string;
  name: string;
  time?: string;
  board?: string;
  keyword?: string;
}

export interface LimitUpTheme {
  name: string;
  count?: number;
  stocks: LimitUpStock[];
}

export interface LimitUpDay {
  pick_date: string;
  themes: LimitUpTheme[];
}

export interface LadderItem {
  code: string;
  name: string;
  boards: number;
  board_text: string;
  time: string;
  keyword: string;
}

export interface DayThemeStat {
  name: string;
  cnt: number;
  height: number;
  ladder: LadderItem[];
}

export type ThemeCategory = 'new' | 'active' | 'aging' | 'cooling';

export interface ThemeFeatures {
  cnt: number;
  streak: number;
  prev5: number;
  peak5: number;
}

/** 历史：日期升序 + 每个题材逐日涨停家数（与 dates 等长，无数据记 0） */
export interface ThemeHistory {
  dates: string[];
  counts: Map<string, number[]>;
}

export type CalibKind = 'continue' | 'ferment';

export interface CalibRow {
  kind: CalibKind;
  bucket_key: string;
  bucket: Record<string, string>;
  prob: number;
  sample_n: number;
}

export interface ProbResult {
  p: number;
  n: number;
}

export type EnvLevel = 'cold' | 'mid' | 'hot';

export interface EnvPoint {
  date: string;
  prem1d: number | null;
}

export interface EnvResult {
  prem1d: number | null;
  prem3d: number | null;
  pctRank: number | null;
  level: EnvLevel | null;
}

export interface Outcome {
  actual_next_zt: number | null;
  hit: boolean | null;
  ferment_hit: boolean | null;
}

export interface DriftResult {
  n: number;
  predicted: number | null;
  actual: number | null;
  gap: number | null;
  alarm: boolean;
}

// ===== 题材建档 =====

/** 解析连板数：「首板」=1，「8天4板」=4，「3连板」=3，无法识别按 1 */
export function parseBoards(board: string | undefined): number {
  if (!board) return 1;
  const m = board.match(/(\d+)\s*(?:连)?板/);
  return m ? Number(m[1]) : 1;
}

/** 把一天的韭研题材聚合为题材统计（排除公告/其他/ST，同题材内按代码去重） */
export function aggregateDay(day: LimitUpDay): DayThemeStat[] {
  const out: DayThemeStat[] = [];
  for (const theme of day.themes ?? []) {
    const name = (theme.name ?? '').trim();
    if (!name || EXCLUDED_THEMES.includes(name)) continue;
    const seen = new Set<string>();
    const ladder: LadderItem[] = [];
    for (const s of theme.stocks ?? []) {
      if (!s.code || seen.has(s.code)) continue;
      seen.add(s.code);
      ladder.push({
        code: s.code,
        name: s.name ?? '',
        boards: parseBoards(s.board),
        board_text: s.board ?? '',
        time: s.time ?? '',
        keyword: s.keyword ?? '',
      });
    }
    if (ladder.length === 0) continue;
    // 梯队：连板数降序，同板数按封板时间升序
    ladder.sort((a, b) => b.boards - a.boards || a.time.localeCompare(b.time));
    out.push({ name, cnt: ladder.length, height: ladder[0].boards, ladder });
  }
  return out;
}

/** 由多日数据构建题材历史（输入可乱序，内部按日期升序） */
export function buildHistory(days: LimitUpDay[]): ThemeHistory {
  const sorted = [...days].sort((a, b) => a.pick_date.localeCompare(b.pick_date));
  const dates = sorted.map((d) => d.pick_date);
  const counts = new Map<string, number[]>();
  sorted.forEach((day, i) => {
    for (const stat of aggregateDay(day)) {
      let arr = counts.get(stat.name);
      if (!arr) {
        arr = new Array<number>(dates.length).fill(0);
        counts.set(stat.name, arr);
      }
      arr[i] = stat.cnt;
    }
  });
  return { dates, counts };
}

/** 某题材在第 i 个交易日的特征 */
export function featuresAt(series: number[], i: number): ThemeFeatures {
  const cnt = series[i] ?? 0;
  let streak = 0;
  for (let k = i; k >= 0 && series[k] > 0; k--) streak++;
  let prev5 = 0;
  let peak5 = 0;
  for (let k = Math.max(0, i - 5); k < i; k++) {
    prev5 += series[k];
    peak5 = Math.max(peak5, series[k]);
  }
  return { cnt, streak, prev5, peak5 };
}

/** 分类；不入任何榜单返回 null */
export function classify(f: ThemeFeatures): ThemeCategory | null {
  if (f.cnt >= MIN_ZT) {
    if (f.prev5 <= 1) return 'new';
    if (f.streak >= AGING_STREAK) return 'aging';
    return 'active';
  }
  if (f.cnt <= COOLING_MAX_TODAY && f.peak5 >= COOLING_PEAK) return 'cooling';
  return null;
}

// ===== 概率表 =====

export function cntBucket(cnt: number): string {
  if (cnt <= 4) return '3-4';
  if (cnt <= 6) return '5-6';
  if (cnt <= 10) return '7-10';
  if (cnt <= 15) return '11-15';
  return '16+';
}

export function streakBucket(streak: number): string {
  if (streak <= 1) return '1';
  if (streak <= 3) return '2-3';
  if (streak <= 6) return '4-6';
  if (streak <= 10) return '7-10';
  return '11+';
}

export function fermentBucket(cnt: number): string {
  if (cnt <= 3) return '3';
  if (cnt <= 5) return '4-5';
  if (cnt <= 9) return '6-9';
  return '10+';
}

/** 发酵结果：从第 i 日起未来 3 日中 >=2 日有 >=2 家涨停；数据不足返回 null */
export function fermentOutcome(series: number[], i: number): boolean | null {
  if (i + 3 >= series.length) return null;
  let days = 0;
  for (let k = 1; k <= 3; k++) if (series[i + k] >= 2) days++;
  return days >= 2;
}

interface Acc {
  hit: number;
  n: number;
  bucket: Record<string, string>;
}

function bump(map: Map<string, Acc>, key: string, bucket: Record<string, string>, hit: boolean) {
  const a = map.get(key) ?? { hit: 0, n: 0, bucket };
  a.n += 1;
  if (hit) a.hit += 1;
  map.set(key, a);
}

function toRows(kind: CalibKind, map: Map<string, Acc>): CalibRow[] {
  return [...map.entries()].map(([bucket_key, a]) => ({
    kind,
    bucket_key,
    bucket: a.bucket,
    prob: a.hit / a.n,
    sample_n: a.n,
  }));
}

/**
 * 构建概率表：只使用「结果日 < cutoff」的样本，杜绝偷看未来。
 * 延续样本的结果日 = i+1；发酵样本的结果日 = i+3。
 */
export function buildCalib(history: ThemeHistory, cutoff: string): CalibRow[] {
  const cont = new Map<string, Acc>();
  const fer = new Map<string, Acc>();
  const { dates } = history;
  for (const series of history.counts.values()) {
    for (let i = 0; i < dates.length; i++) {
      if (series[i] < MIN_ZT) continue;
      const f = featuresAt(series, i);
      if (i + 1 < dates.length && dates[i + 1] < cutoff) {
        const hit = series[i + 1] >= MIN_ZT;
        const cb = cntBucket(f.cnt);
        const sb = streakBucket(f.streak);
        bump(cont, 'all', {}, hit);
        bump(cont, `cnt=${cb}`, { cnt: cb }, hit);
        bump(cont, `cnt=${cb}|streak=${sb}`, { cnt: cb, streak: sb }, hit);
      }
      if (f.prev5 <= 1 && i + 3 < dates.length && dates[i + 3] < cutoff) {
        const hit = fermentOutcome(series, i) === true;
        const fb = fermentBucket(f.cnt);
        bump(fer, 'all', {}, hit);
        bump(fer, `cnt=${fb}`, { cnt: fb }, hit);
      }
    }
  }
  return [...toRows('continue', cont), ...toRows('ferment', fer)];
}

function pick(rows: CalibRow[], kind: CalibKind, keys: string[]): ProbResult | null {
  for (const key of keys) {
    const r = rows.find((x) => x.kind === kind && x.bucket_key === key);
    if (r && (r.sample_n >= MIN_CELL_N || key === 'all')) return { p: r.prob, n: r.sample_n };
  }
  return null;
}

/** 查延续概率：家数×连续天数 → 家数 → 全体 */
export function lookupContinue(rows: CalibRow[], cnt: number, streak: number): ProbResult | null {
  const cb = cntBucket(cnt);
  return pick(rows, 'continue', [`cnt=${cb}|streak=${streakBucket(streak)}`, `cnt=${cb}`, 'all']);
}

/** 查发酵概率：首日家数 → 全体 */
export function lookupFerment(rows: CalibRow[], cnt: number): ProbResult | null {
  return pick(rows, 'ferment', [`cnt=${fermentBucket(cnt)}`, 'all']);
}

/** 概率表版本：按月，YYYY-MM；cutoff 为当月 1 日 */
export function calibVersion(date: string): string {
  return date.slice(0, 7);
}

export function calibCutoff(version: string): string {
  return `${version}-01`;
}

// ===== 对账 =====

/** 第 i 日题材的实际结果（次日家数、延续是否兑现、发酵是否兑现） */
export function outcomeAt(series: number[], i: number, category: ThemeCategory): Outcome {
  const next = i + 1 < series.length ? series[i + 1] : null;
  const isZt = category !== 'cooling';
  return {
    actual_next_zt: next,
    hit: next === null || !isZt ? null : next >= MIN_ZT,
    ferment_hit: category === 'new' ? fermentOutcome(series, i) : null,
  };
}

/** 失准检查：预测均值 − 实际兑现率，绝对值超阈值且样本足够则报警 */
export function computeDrift(rows: { p_continue: number | null; hit: boolean | null }[]): DriftResult {
  const valid = rows.filter((r) => r.p_continue !== null && r.hit !== null);
  const n = valid.length;
  if (n === 0) return { n: 0, predicted: null, actual: null, gap: null, alarm: false };
  const predicted = valid.reduce((s, r) => s + (r.p_continue as number), 0) / n;
  const actual = valid.filter((r) => r.hit).length / n;
  const gap = predicted - actual;
  return { n, predicted, actual, gap, alarm: n >= DRIFT_MIN_N && Math.abs(gap) > DRIFT_GAP };
}

// ===== 追涨环境 =====

/** 当日溢价：昨日涨停股（已排除 ST）今日平均涨幅，含下跌股 */
export function dailyPremium(details: { change_pct?: number | null }[] | null | undefined): number | null {
  const vals = (details ?? [])
    .map((d) => d.change_pct)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (vals.length === 0) return null;
  return vals.reduce((s, v) => s + v, 0) / vals.length;
}

function mean3(points: EnvPoint[], i: number): number | null {
  const vals = points
    .slice(Math.max(0, i - 2), i + 1)
    .map((p) => p.prem1d)
    .filter((v): v is number => v !== null);
  return vals.length >= 2 ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
}

/** 计算序列最后一日的追涨环境（points 按日期升序，最后一个为目标日） */
export function computeEnv(points: EnvPoint[]): EnvResult {
  const last = points.length - 1;
  if (last < 0) return { prem1d: null, prem3d: null, pctRank: null, level: null };
  const prem3d = mean3(points, last);
  const window: number[] = [];
  for (let i = Math.max(0, last - ENV_WINDOW + 1); i <= last; i++) {
    const v = mean3(points, i);
    if (v !== null) window.push(v);
  }
  let pctRank: number | null = null;
  let level: EnvLevel | null = null;
  if (prem3d !== null && window.length >= ENV_MIN_DAYS) {
    pctRank = window.filter((v) => v <= prem3d).length / window.length;
    level = pctRank <= 1 / 3 ? 'cold' : pctRank > 2 / 3 ? 'hot' : 'mid';
  }
  return { prem1d: points[last].prem1d, prem3d, pctRank, level };
}
