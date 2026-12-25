import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  summarizeDays,
  calibBins,
  buildReconcile,
  buildHeat,
  buildList,
  type ResolvedRow,
  type RecentRow,
  type RecentEnv,
} from './theme-radar-summary';

function rr(
  d: string,
  name: string,
  c: RecentRow['category'],
  zt: number,
  p: number | null = null,
  hit: boolean | null = null,
  pf: number | null = null,
  fh: boolean | null = null,
): RecentRow {
  return { trade_date: d, theme_name: name, category: c, zt_count: zt, p_continue: p, p_ferment: pf, hit, ferment_hit: fh };
}

test('summarizeDays 按日期汇总、卡片题材按概率排序并截断', () => {
  const env: RecentEnv[] = [{ trade_date: '2026-12-24', level: 'cold', prem_3d: 0.6, calib_ok: 'ok' }];
  const s = summarizeDays(
    [
      rr('2026-12-23', '甲', 'active', 3, 0.3),
      rr('2026-12-24', '乙', 'aging', 20, 0.7),
      rr('2026-12-24', '丙', 'new', 4, 0.3, null, 0.2),
      rr('2026-12-24', '丁', 'cooling', 1),
      rr('2026-12-24', '戊', 'active', 5, 0.5),
      rr('2026-12-24', '己', 'active', 3, 0.2),
      rr('2026-12-24', '庚', 'active', 3, 0.1),
      rr('2026-12-24', '辛', 'active', 9, 0.6),
    ],
    env,
  );
  assert.equal(s[0].trade_date, '2026-12-24');
  assert.equal(s[0].main_count, 5);
  assert.equal(s[0].new_count, 1);
  assert.equal(s[0].cooling_count, 1);
  assert.equal(s[0].level, 'cold');
  assert.deepEqual(
    s[0].main.map((m) => m.name),
    ['乙', '辛', '戊', '己'],
  );
  assert.equal(s[0].main[0].aging, true);
  assert.deepEqual(s[0].fresh, [{ name: '丙', zt: 4, p: 0.2, aging: false }]);
  assert.equal(s[1].trade_date, '2026-12-23');
  assert.equal(s[1].level, null);
});

test('buildHeat 只取近 10 日上过主线/新方向的题材，按累计家数排序', () => {
  const rows: RecentRow[] = [];
  for (let k = 1; k <= 12; k++) {
    const d = `2026-12-${String(k).padStart(2, '0')}`;
    rows.push(rr(d, '甲', 'active', 3));
  }
  rows.push(rr('2026-12-12', '乙', 'new', 8));
  rows.push(rr('2026-12-11', '乙', 'cooling', 1));
  rows.push(rr('2026-12-12', '丙', 'cooling', 2)); // 只在降温里出现，不进格子
  rows.push(rr('2026-12-01', '丁', 'active', 30)); // 超出近 10 日，不进格子
  const { dates, heat } = buildHeat(rows);
  assert.equal(dates.length, 10);
  assert.equal(dates[0], '2026-12-03');
  assert.deepEqual(
    heat.map((h) => h.name),
    ['甲', '乙'],
  );
  const yi = heat[1].cells;
  assert.equal(yi[7], null);
  assert.deepEqual(yi[8], { zt: 1, category: 'cooling' });
  assert.deepEqual(yi[9], { zt: 8, category: 'new' });
});

test('buildList 总览：主线兑现、发酵率、失准与环境走势', () => {
  const rows: RecentRow[] = [
    rr('2026-12-22', '甲', 'active', 5, 0.6, true),
    rr('2026-12-22', '乙', 'aging', 12, 0.8, false),
    rr('2026-12-22', '丙', 'new', 3, 0.2, false, 0.1, true),
    rr('2026-12-23', '甲', 'active', 4, 0.5, null),
  ];
  const env: RecentEnv[] = [
    { trade_date: '2026-12-23', level: 'hot', prem_3d: 2, calib_ok: null },
    { trade_date: '2026-12-22', level: null, prem_3d: null, calib_ok: 'ok' },
  ];
  const { days, overview } = buildList(rows, env, 1);
  assert.equal(days.length, 1);
  assert.equal(overview.main_hit.n, 2);
  assert.equal(overview.main_hit.days, 1);
  assert.ok(Math.abs((overview.main_hit.predicted ?? 0) - 0.7) < 1e-9);
  assert.equal(overview.main_hit.actual, 0.5);
  assert.deepEqual(overview.ferment, { n: 1, rate: 1, base: 0.17 });
  assert.equal(overview.calib_alarm, true);
  assert.deepEqual(
    overview.env_trend.map((e) => e.trade_date),
    ['2026-12-22', '2026-12-23'],
  );
  assert.deepEqual(buildList([], [], 60).overview.main_hit, { days: 0, n: 0, predicted: null, actual: null });
});

test('calibBins 分档统计，0 归入首档', () => {
  const bins = calibBins([
    { p: 0, hit: false },
    { p: 0.2, hit: true },
    { p: 0.5, hit: true },
    { p: 0.5, hit: false },
  ]);
  assert.equal(bins.length, 2);
  assert.deepEqual(bins[0], { label: '0-30%', n: 2, predicted: 0.1, actual: 0.5 });
  assert.equal(bins[1].label, '45-60%');
  assert.equal(bins[1].actual, 0.5);
});

function row(d: string, c: ResolvedRow['category'], p: number | null, hit: boolean | null, fh: boolean | null = null): ResolvedRow {
  return { trade_date: d, category: c, p_continue: p, p_ferment: null, hit, ferment_hit: fh };
}

test('buildReconcile 上一日兑现、发酵率与失准报警', () => {
  const rows: ResolvedRow[] = [];
  // 20 天，每天 2 个主线，预测 0.8，实际一半兑现 → 偏差 0.3，样本 40 → 报警
  for (let k = 1; k <= 20; k++) {
    const d = `2026-12-${String(k).padStart(2, '0')}`;
    rows.push(row(d, 'active', 0.8, true), row(d, 'aging', 0.8, false));
  }
  rows.push(row('2026-12-10', 'new', 0.3, false, true), row('2026-12-11', 'new', 0.3, false, false));
  rows.push(row('2026-12-20', 'cooling', null, null));
  const r = buildReconcile(rows);
  assert.equal(r.prev?.trade_date, '2026-12-20');
  assert.equal(r.prev?.n, 2);
  assert.ok(Math.abs((r.prev?.expected ?? 0) - 1.6) < 1e-9);
  assert.equal(r.prev?.hit, 1);
  assert.equal(r.ferment.n, 2);
  assert.equal(r.ferment.rate, 0.5);
  assert.equal(r.drift.alarm, true);
  assert.equal(r.drift.n, 42);
});

test('buildReconcile 空数据', () => {
  const r = buildReconcile([]);
  assert.equal(r.prev, null);
  assert.equal(r.drift.alarm, false);
  assert.equal(r.ferment.rate, null);
});
