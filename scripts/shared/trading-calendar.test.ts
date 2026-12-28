import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isHoliday, isTradingDay } from './trading-calendar';

test('2026 年节假日仍然生效', () => {
  assert.equal(isHoliday('2026-10-07'), true);
  assert.equal(isTradingDay('2026-10-08'), true);
});

test('2027 年休市日（上交所 2026-12-23 公告）', () => {
  for (const d of ['2027-01-01', '2027-02-05', '2027-02-12', '2027-04-05',
    '2027-05-03', '2027-05-05', '2027-06-09', '2027-09-15', '2027-10-01', '2027-10-07']) {
    assert.equal(isTradingDay(d), false, d);
  }
});

test('2027 年节后开市日与调休周末', () => {
  for (const d of ['2027-01-04', '2027-02-15', '2027-04-06', '2027-05-06',
    '2027-06-10', '2027-09-16', '2027-10-08']) {
    assert.equal(isTradingDay(d), true, d);
  }
  // 调休上班的周末，交易所照常休市
  for (const d of ['2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09']) {
    assert.equal(isTradingDay(d), false, d);
  }
});
