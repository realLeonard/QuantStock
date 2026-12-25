import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBoards,
  aggregateDay,
  buildHistory,
  featuresAt,
  classify,
  cntBucket,
  streakBucket,
  fermentBucket,
  fermentOutcome,
  buildCalib,
  lookupContinue,
  lookupFerment,
  calibVersion,
  outcomeAt,
  computeDrift,
  dailyPremium,
  computeEnv,
  type LimitUpDay,
  type CalibRow,
  type EnvPoint,
} from './lib';

function stocks(n: number, prefix = 'S'): { code: string; name: string; board: string; time: string }[] {
  return Array.from({ length: n }, (_, k) => ({
    code: `${prefix}${k}`,
    name: `股${k}`,
    board: '首板',
    time: `10:${String(k).padStart(2, '0')}`,
  }));
}

function day(date: string, themes: Record<string, number>): LimitUpDay {
  return {
    pick_date: date,
    themes: Object.entries(themes).map(([name, n]) => ({ name, stocks: stocks(n, name) })),
  };
}

test('parseBoards 识别各种板数写法', () => {
  assert.equal(parseBoards('首板'), 1);
  assert.equal(parseBoards('8天4板'), 4);
  assert.equal(parseBoards('3连板'), 3);
  assert.equal(parseBoards('2天2板'), 2);
  assert.equal(parseBoards(undefined), 1);
  assert.equal(parseBoards('反包'), 1);
});

test('aggregateDay 排除公告/其他，去重并按板数、时间排梯队', () => {
  const stats = aggregateDay({
    pick_date: '2026-12-24',
    themes: [
      {
        name: '机器人',
        stocks: [
          { code: 'A', name: '甲', board: '首板', time: '10:00' },
          { code: 'B', name: '乙', board: '8天4板', time: '09:36' },
          { code: 'C', name: '丙', board: '3天3板', time: '09:31' },
          { code: 'A', name: '甲', board: '首板', time: '10:00' },
          { code: 'D', name: '丁', board: '首板', time: '09:50' },
        ],
      },
      { name: '公告', stocks: [{ code: 'X', name: '某', board: '首板' }] },
      { name: '其他', stocks: [{ code: 'Y', name: '某', board: '首板' }] },
    ],
  });
  assert.equal(stats.length, 1);
  assert.equal(stats[0].cnt, 4);
  assert.equal(stats[0].height, 4);
  assert.deepEqual(
    stats[0].ladder.map((l) => l.code),
    ['B', 'C', 'D', 'A'],
  );
});

test('buildHistory 按日期排序并补 0', () => {
  const h = buildHistory([day('2026-01-06', { 甲: 2 }), day('2026-01-05', { 甲: 3, 乙: 1 })]);
  assert.deepEqual(h.dates, ['2026-01-05', '2026-01-06']);
  assert.deepEqual(h.counts.get('甲'), [3, 2]);
  assert.deepEqual(h.counts.get('乙'), [1, 0]);
});

test('featuresAt 计算连续天数、前5日合计与峰值', () => {
  const s = [0, 2, 7, 0, 1, 3, 4, 5];
  assert.deepEqual(featuresAt(s, 7), { cnt: 5, streak: 4, prev5: 15, peak5: 7 });
  assert.deepEqual(featuresAt(s, 0), { cnt: 0, streak: 0, prev5: 0, peak5: 0 });
  assert.deepEqual(featuresAt(s, 3), { cnt: 0, streak: 0, prev5: 9, peak5: 7 });
});

test('classify 四类判定', () => {
  assert.equal(classify({ cnt: 3, streak: 1, prev5: 1, peak5: 1 }), 'new');
  assert.equal(classify({ cnt: 5, streak: 12, prev5: 20, peak5: 6 }), 'aging');
  assert.equal(classify({ cnt: 4, streak: 3, prev5: 6, peak5: 3 }), 'active');
  assert.equal(classify({ cnt: 1, streak: 5, prev5: 30, peak5: 8 }), 'cooling');
  assert.equal(classify({ cnt: 2, streak: 2, prev5: 4, peak5: 3 }), null);
});

test('分档边界', () => {
  assert.deepEqual([3, 4, 5, 6, 7, 10, 11, 15, 16].map(cntBucket), [
    '3-4', '3-4', '5-6', '5-6', '7-10', '7-10', '11-15', '11-15', '16+',
  ]);
  assert.deepEqual([1, 2, 3, 4, 6, 7, 10, 11].map(streakBucket), [
    '1', '2-3', '2-3', '4-6', '4-6', '7-10', '7-10', '11+',
  ]);
  assert.deepEqual([3, 4, 5, 6, 9, 10].map(fermentBucket), ['3', '4-5', '4-5', '6-9', '6-9', '10+']);
});

test('fermentOutcome 未来3日>=2日有>=2家才算发酵', () => {
  assert.equal(fermentOutcome([3, 2, 0, 2], 0), true);
  assert.equal(fermentOutcome([3, 2, 1, 1], 0), false);
  assert.equal(fermentOutcome([3, 2, 2], 0), null);
});

test('buildCalib 只用结果日早于 cutoff 的样本', () => {
  const days = [
    day('2026-01-05', { 甲: 3 }),
    day('2026-01-06', { 甲: 4 }),
    day('2026-01-07', { 甲: 1 }),
    day('2026-02-02', { 甲: 5 }),
    day('2026-02-03', { 甲: 6 }),
  ];
  const h = buildHistory(days);
  const rows = buildCalib(h, '2026-02-01');
  const all = rows.find((r) => r.kind === 'continue' && r.bucket_key === 'all');
  // 01-05→01-06 延续；01-06→01-07 未延续；01-07 不足 3 家；02-02 的结果日 02-03 >= cutoff 不计
  assert.equal(all?.sample_n, 2);
  assert.equal(all?.prob, 0.5);
  // 发酵：01-05 新冒头，结果日 02-02 >= cutoff，不计
  assert.equal(rows.filter((r) => r.kind === 'ferment').length, 0);
  const rows2 = buildCalib(h, '2026-03-01');
  const fer = rows2.find((r) => r.kind === 'ferment' && r.bucket_key === 'all');
  // 01-05 前无数据（新冒头），未来 3 日 [4,1,5] 中 2 日 >=2 → 发酵；01-06 前5日合计 3 不算新冒头
  assert.equal(fer?.sample_n, 1);
  assert.equal(fer?.prob, 1);
});

test('lookupContinue 样本不足时逐级回退', () => {
  const rows: CalibRow[] = [
    { kind: 'continue', bucket_key: 'all', bucket: {}, prob: 0.3, sample_n: 500 },
    { kind: 'continue', bucket_key: 'cnt=5-6', bucket: { cnt: '5-6' }, prob: 0.5, sample_n: 100 },
    { kind: 'continue', bucket_key: 'cnt=5-6|streak=1', bucket: {}, prob: 0.9, sample_n: 10 },
    { kind: 'continue', bucket_key: 'cnt=5-6|streak=2-3', bucket: {}, prob: 0.6, sample_n: 40 },
    { kind: 'ferment', bucket_key: 'all', bucket: {}, prob: 0.17, sample_n: 200 },
  ];
  assert.deepEqual(lookupContinue(rows, 5, 2), { p: 0.6, n: 40 });
  assert.deepEqual(lookupContinue(rows, 6, 1), { p: 0.5, n: 100 });
  assert.deepEqual(lookupContinue(rows, 20, 1), { p: 0.3, n: 500 });
  assert.deepEqual(lookupFerment(rows, 3), { p: 0.17, n: 200 });
  assert.equal(lookupContinue([], 3, 1), null);
});

test('calibVersion 按月', () => {
  assert.equal(calibVersion('2026-12-24'), '2026-12');
});

test('outcomeAt 回填次日家数、延续与发酵结果', () => {
  const s = [3, 4, 1, 2];
  assert.deepEqual(outcomeAt(s, 0, 'new'), { actual_next_zt: 4, hit: true, ferment_hit: true });
  assert.deepEqual(outcomeAt(s, 1, 'active'), { actual_next_zt: 1, hit: false, ferment_hit: null });
  assert.deepEqual(outcomeAt(s, 2, 'cooling'), { actual_next_zt: 2, hit: null, ferment_hit: null });
  assert.deepEqual(outcomeAt(s, 3, 'active'), { actual_next_zt: null, hit: null, ferment_hit: null });
});

test('computeDrift 样本足够且偏差超 15 个百分点才报警', () => {
  const over = Array.from({ length: 40 }, (_, k) => ({ p_continue: 0.7, hit: k < 20 }));
  const r = computeDrift(over);
  assert.equal(r.n, 40);
  assert.ok(Math.abs((r.gap ?? 0) - 0.2) < 1e-9);
  assert.equal(r.alarm, true);
  assert.equal(computeDrift(over.slice(0, 39)).alarm, false);
  const ok = Array.from({ length: 50 }, (_, k) => ({ p_continue: 0.5, hit: k % 2 === 0 }));
  assert.equal(computeDrift(ok).alarm, false);
  assert.equal(computeDrift([{ p_continue: null, hit: true }]).n, 0);
});

test('dailyPremium 含下跌股取全体均值', () => {
  assert.equal(dailyPremium([{ change_pct: 10 }, { change_pct: -4 }, { change_pct: null }]), 3);
  assert.equal(dailyPremium([]), null);
  assert.equal(dailyPremium(null), null);
});

test('computeEnv 分位与三档', () => {
  const pts: EnvPoint[] = Array.from({ length: 60 }, (_, k) => ({
    date: `d${k}`,
    prem1d: k,
  }));
  const hot = computeEnv(pts);
  assert.equal(hot.prem3d, 58);
  assert.equal(hot.pctRank, 1);
  assert.equal(hot.level, 'hot');
  const cold = computeEnv([...pts, { date: 'x', prem1d: -50 }, { date: 'y', prem1d: -50 }]);
  assert.equal(cold.level, 'cold');
  // 样本不足 40 天不出档
  assert.equal(computeEnv(pts.slice(0, 30)).level, null);
  assert.equal(computeEnv([]).level, null);
});
