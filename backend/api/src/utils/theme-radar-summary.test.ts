import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeDays, calibBins, buildReconcile, type ResolvedRow } from './theme-radar-summary';

test('summarizeDays 按日期汇总并降序', () => {
  const s = summarizeDays([
    { trade_date: '2026-12-23', category: 'active' },
    { trade_date: '2026-12-24', category: 'aging' },
    { trade_date: '2026-12-24', category: 'new' },
    { trade_date: '2026-12-24', category: 'cooling' },
    { trade_date: '2026-12-24', category: 'active' },
  ]);
  assert.deepEqual(s[0], { trade_date: '2026-12-24', main_count: 2, new_count: 1, cooling_count: 1 });
  assert.equal(s[1].trade_date, '2026-12-23');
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
