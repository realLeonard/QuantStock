/**
 * 题材雷达 · 对账汇总（纯函数）
 * 口径与 scripts/theme-radar/lib.ts 保持一致（失准阈值、分档）
 */
import type {
  ThemeRadarCategory,
  ThemeRadarDaySummary,
  ThemeRadarCalibBin,
  ThemeRadarReconcile,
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

/** 按日期汇总各榜单题材数（日期降序） */
export function summarizeDays(
  rows: { trade_date: string; category: ThemeRadarCategory }[],
): ThemeRadarDaySummary[] {
  const map = new Map<string, ThemeRadarDaySummary>();
  for (const r of rows) {
    const s = map.get(r.trade_date) ?? {
      trade_date: r.trade_date,
      main_count: 0,
      new_count: 0,
      cooling_count: 0,
    };
    if (isMain(r.category)) s.main_count++;
    else if (r.category === 'new') s.new_count++;
    else s.cooling_count++;
    map.set(r.trade_date, s);
  }
  return [...map.values()].sort((a, b) => b.trade_date.localeCompare(a.trade_date));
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
