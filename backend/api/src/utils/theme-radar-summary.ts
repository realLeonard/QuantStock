/**
 * 题材雷达 · 对账汇总（纯函数）
 * 口径与 scripts/theme-radar/lib.ts 保持一致（失准阈值、分档）
 */
import type {
  ThemeRadarCategory,
  ThemeRadarDaySummary,
  ThemeRadarCalibBin,
  ThemeRadarReconcile,
  ThemeRadarEnvLevel,
  ThemeRadarList,
  ThemeRadarPick,
  ThemeRadarHeatRow,
} from '@quantstock/types';

/** 新冒头题材平均发酵率基准（研究结论，docs/sector-prediction-v4.md §1） */
export const FERMENT_BASE = 0.17;
export const DRIFT_DAYS = 20;
export const DRIFT_MIN_N = 40;
export const DRIFT_GAP = 0.15;
const BIN_EDGES = [0, 0.3, 0.45, 0.6, 0.75, 1];

export interface ResolvedRow {
  trade_date: string;
  category: ThemeRadarCategory;
  p_continue: number | null;
  p_ferment: number | null;
  hit: boolean | null;
  ferment_hit: boolean | null;
}

const isMain = (c: ThemeRadarCategory): boolean => c === 'active' || c === 'aging';

/** 列表页用到的题材行字段 */
export interface RecentRow {
  trade_date: string;
  theme_name: string;
  category: ThemeRadarCategory;
  zt_count: number;
  p_continue: number | null;
  p_ferment: number | null;
  hit: boolean | null;
  ferment_hit: boolean | null;
}

export interface RecentEnv {
  trade_date: string;
  level: ThemeRadarEnvLevel | null;
  prem_3d: number | null;
  calib_ok: string | null;
}

export const CARD_MAIN = 4;
export const CARD_NEW = 3;
export const HEAT_DAYS = 10;
export const HEAT_THEMES = 12;

const byProbDesc = (a: ThemeRadarPick, b: ThemeRadarPick): number =>
  (b.p ?? -1) - (a.p ?? -1) || b.zt - a.zt;

/** 按日期汇总各榜单题材数与卡片题材（日期降序） */
export function summarizeDays(rows: RecentRow[], env: RecentEnv[] = []): ThemeRadarDaySummary[] {
  const levelOf = new Map(env.map((e) => [e.trade_date, e.level]));
  const map = new Map<string, ThemeRadarDaySummary>();
  for (const r of rows) {
    const s = map.get(r.trade_date) ?? {
      trade_date: r.trade_date,
      main_count: 0,
      new_count: 0,
      cooling_count: 0,
      level: levelOf.get(r.trade_date) ?? null,
      main: [],
      fresh: [],
    };
    if (isMain(r.category)) {
      s.main_count++;
      s.main.push({ name: r.theme_name, zt: r.zt_count, p: r.p_continue, aging: r.category === 'aging' });
    } else if (r.category === 'new') {
      s.new_count++;
      s.fresh.push({ name: r.theme_name, zt: r.zt_count, p: r.p_ferment, aging: false });
    } else {
      s.cooling_count++;
    }
    map.set(r.trade_date, s);
  }
  for (const s of map.values()) {
    s.main = s.main.sort(byProbDesc).slice(0, CARD_MAIN);
    s.fresh = s.fresh.sort(byProbDesc).slice(0, CARD_NEW);
  }
  return [...map.values()].sort((a, b) => b.trade_date.localeCompare(a.trade_date));
}

/** 热度格子：近 HEAT_DAYS 个交易日内上过主线/新方向的题材，按累计涨停家数取前 HEAT_THEMES 个 */
export function buildHeat(rows: RecentRow[]): { dates: string[]; heat: ThemeRadarHeatRow[] } {
  const dates = [...new Set(rows.map((r) => r.trade_date))].sort().slice(-HEAT_DAYS);
  const idx = new Map(dates.map((d, k) => [d, k]));
  const byTheme = new Map<string, ThemeRadarHeatRow & { total: number; listed: boolean }>();
  for (const r of rows) {
    const k = idx.get(r.trade_date);
    if (k === undefined) continue;
    const t = byTheme.get(r.theme_name) ?? {
      name: r.theme_name,
      cells: dates.map(() => null),
      total: 0,
      listed: false,
    };
    t.cells[k] = { zt: r.zt_count, category: r.category };
    t.total += r.zt_count;
    if (r.category !== 'cooling') t.listed = true;
    byTheme.set(r.theme_name, t);
  }
  const heat = [...byTheme.values()]
    .filter((t) => t.listed)
    .sort((a, b) => b.total - a.total)
    .slice(0, HEAT_THEMES)
    .map(({ name, cells }) => ({ name, cells }));
  return { dates, heat };
}

/** 列表页：卡片 + 顶部总览 */
export function buildList(rows: RecentRow[], env: RecentEnv[], limit: number): ThemeRadarList {
  const days = summarizeDays(rows, env).slice(0, limit);

  const mainRows = lastDays(
    rows.filter((r) => isMain(r.category) && r.p_continue !== null && r.hit !== null),
    DRIFT_DAYS,
  );
  const n = mainRows.length;
  const ferRows = lastDays(
    rows.filter((r) => r.category === 'new' && r.ferment_hit !== null),
    60,
  );
  const envAsc = [...env].sort((a, b) => a.trade_date.localeCompare(b.trade_date));
  const latest = envAsc[envAsc.length - 1];
  const { dates, heat } = buildHeat(rows);

  return {
    days,
    overview: {
      main_hit: {
        days: new Set(mainRows.map((r) => r.trade_date)).size,
        n,
        predicted: n ? mainRows.reduce((s, r) => s + (r.p_continue as number), 0) / n : null,
        actual: n ? mainRows.filter((r) => r.hit).length / n : null,
      },
      ferment: {
        n: ferRows.length,
        rate: ferRows.length ? ferRows.filter((r) => r.ferment_hit).length / ferRows.length : null,
        base: FERMENT_BASE,
      },
      calib_alarm: latest ? latest.calib_ok === null : false,
      env_trend: envAsc.map((e) => ({ trade_date: e.trade_date, prem_3d: e.prem_3d, level: e.level })),
      heat_dates: dates,
      heat,
    },
  };
}

/** 分档校准表：预测概率分档后对比实际兑现率 */
export function calibBins(rows: { p: number; hit: boolean }[]): ThemeRadarCalibBin[] {
  const out: ThemeRadarCalibBin[] = [];
  for (let k = 0; k < BIN_EDGES.length - 1; k++) {
    const lo = BIN_EDGES[k];
    const hi = BIN_EDGES[k + 1];
    const inBin = rows.filter((r) => (k === 0 ? r.p >= lo : r.p > lo) && r.p <= hi);
    if (inBin.length === 0) continue;
    out.push({
      label: `${Math.round(lo * 100)}-${Math.round(hi * 100)}%`,
      n: inBin.length,
      predicted: inBin.reduce((s, r) => s + r.p, 0) / inBin.length,
      actual: inBin.filter((r) => r.hit).length / inBin.length,
    });
  }
  return out;
}

/** 最近 N 个交易日（按出现的日期计）的行 */
function lastDays<T extends { trade_date: string }>(rows: T[], n: number): T[] {
  const dates = [...new Set(rows.map((r) => r.trade_date))].sort().slice(-n);
  const set = new Set(dates);
  return rows.filter((r) => set.has(r.trade_date));
}

/**
 * 汇总对账：rows 为目标日之前的历史榜单行（已回填结果）
 */
export function buildReconcile(rows: ResolvedRow[]): ThemeRadarReconcile {
  const contRows = rows.filter((r) => r.p_continue !== null && r.hit !== null);
  const toBin = (rs: ResolvedRow[]) => rs.map((r) => ({ p: r.p_continue as number, hit: r.hit as boolean }));

  // 上一交易日的「明日主线」兑现
  const prevDate = [...new Set(rows.map((r) => r.trade_date))].sort().pop();
  let prev: ThemeRadarReconcile['prev'] = null;
  if (prevDate) {
    const pr = contRows.filter((r) => r.trade_date === prevDate && isMain(r.category));
    if (pr.length > 0) {
      prev = {
        trade_date: prevDate,
        n: pr.length,
        expected: pr.reduce((s, r) => s + (r.p_continue as number), 0),
        hit: pr.filter((r) => r.hit).length,
      };
    }
  }

  const r20 = lastDays(contRows, DRIFT_DAYS);
  const r60 = lastDays(contRows, 60);

  const ferRows = lastDays(
    rows.filter((r) => r.category === 'new' && r.ferment_hit !== null),
    60,
  );

  const n = r20.length;
  const predicted = n ? r20.reduce((s, r) => s + (r.p_continue as number), 0) / n : null;
  const actual = n ? r20.filter((r) => r.hit).length / n : null;
  const gap = predicted !== null && actual !== null ? predicted - actual : null;

  return {
    prev,
    rolling20: calibBins(toBin(r20)),
    rolling60: calibBins(toBin(r60)),
    ferment: {
      n: ferRows.length,
      rate: ferRows.length ? ferRows.filter((r) => r.ferment_hit).length / ferRows.length : null,
      base: FERMENT_BASE,
    },
    drift: {
      n,
      predicted,
      actual,
      gap,
      alarm: n >= DRIFT_MIN_N && gap !== null && Math.abs(gap) > DRIFT_GAP,
    },
  };
}
