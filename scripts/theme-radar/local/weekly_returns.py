"""
题材雷达 · 本机周度任务（需要个股行情，只能在本机跑）

1. 环境收益表：按「近 3 日昨涨停股平均涨幅」120 日滚动三分位分冷/中/热，
   统计各档「今日涨停股次日开盘买入持 3 日」相对全市场等权的平均超额 → theme_radar_calib(kind=env)
2. 收益对账：对每个出榜日，计算「明日主线 / 新方向」题材涨停股与全部涨停股的同口径超额
   → theme_radar_returns

数据：TradingStock DuckDB（只读）raw.daily_kline；Supabase limitUpReasons、theme_radar_daily
口径与 scripts/sector-prediction/research-v4/regime.py 一致。

用法（TradingStock 的 venv）：
  ~/Documents/ai-projects/TradingStock/.venv/bin/python -I weekly_returns.py [--dry-run]
"""
from __future__ import annotations

import json
import sys
import time
from datetime import date, datetime, timezone
from pathlib import Path

import duckdb
import numpy as np
import pandas as pd
import requests

DB_PATH = Path.home() / 'Documents/ai-projects/TradingStock/data/trading_stock.duckdb'
ENV_FILE = Path(__file__).resolve().parents[2] / 'scraper/.env'
START = '2025-01-01'
ENV_WINDOW = 120
ENV_MIN_DAYS = 40
MAIN_CATS = {'active', 'aging'}


def load_env() -> tuple[str, str]:
    """从 scripts/scraper/.env 读取 Supabase 地址与 service key（不打印）"""
    kv: dict[str, str] = {}
    for line in ENV_FILE.read_text().splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            k, v = line.split('=', 1)
            kv[k.strip()] = v.strip().strip('"').strip("'")
    url, key = kv.get('SUPABASE_URL', ''), kv.get('SUPABASE_SERVICE_KEY', '')
    if not url or not key:
        raise RuntimeError('scripts/scraper/.env 缺少 SUPABASE_URL / SUPABASE_SERVICE_KEY')
    return url, key


class Supa:
    def __init__(self, url: str, key: str):
        self.base = url.rstrip('/') + '/rest/v1/'
        self.h = {'apikey': key, 'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'}

    def select_all(self, table: str, params: dict[str, str]) -> list[dict]:
        out: list[dict] = []
        page = 1000
        offset = 0
        while True:
            h = {**self.h, 'Range-Unit': 'items', 'Range': f'{offset}-{offset + page - 1}'}
            r = requests.get(self.base + table, params=params, headers=h, timeout=60)
            r.raise_for_status()
            rows = r.json()
            out.extend(rows)
            if len(rows) < page:
                return out
            offset += page

    def upsert(self, table: str, rows: list[dict], on_conflict: str) -> None:
        h = {**self.h, 'Prefer': 'resolution=merge-duplicates,return=minimal'}
        for i in range(0, len(rows), 500):
            r = requests.post(self.base + table, params={'on_conflict': on_conflict},
                              headers=h, data=json.dumps(rows[i:i + 500]), timeout=60)
            if r.status_code >= 300:
                raise RuntimeError(f'写入 {table} 失败：{r.status_code} {r.text[:300]}')


def connect_duckdb(retries: int = 6) -> duckdb.DuckDBPyConnection:
    """日更任务持有写锁时只读连接会失败，等待重试"""
    for k in range(retries):
        try:
            return duckdb.connect(str(DB_PATH), read_only=True)
        except duckdb.IOException:
            if k == retries - 1:
                raise
            time.sleep(300)
    raise RuntimeError('unreachable')


def load_stocks(con: duckdb.DuckDBPyConnection) -> pd.DataFrame:
    stk = con.execute(f"""
        select code, trade_date, open::double AS open, close::double AS close, change_pct::double AS pct
        from raw.daily_kline where trade_date >= '{START}'
    """).df()
    stk = stk[~stk.code.str[:1].isin(['8', '4', '9'])]  # 排除北交所
    stk['trade_date'] = pd.to_datetime(stk.trade_date)
    stk = stk.sort_values(['code', 'trade_date'])
    lim = np.where(stk.code.str[:2].isin(['30', '68']), 19.6, 9.8)
    stk['zt'] = (stk.pct >= lim).astype(int)
    g = stk.groupby('code')
    stk['zt_prev'] = g.zt.shift(1)
    stk['o1'] = g.open.shift(-1)
    stk['c3'] = g.close.shift(-3)
    stk['f3'] = stk.c3 / stk.o1 - 1
    stk['m_f3'] = stk.groupby('trade_date').f3.transform('mean')
    stk['x3'] = (stk.f3 - stk.m_f3) * 100
    limf = np.where(stk.code.str[:2].isin(['30', '68']), 0.196, 0.098)
    stk['buyable'] = (stk.o1 / stk.close - 1) < limf  # 次日一字板买不到
    return stk


def env_table(stk: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """返回 (逐日表, 分档汇总)"""
    D = pd.DataFrame({'prem': stk[stk.zt_prev == 1].groupby('trade_date').pct.mean()})
    b = stk[(stk.zt == 1) & stk.buyable]
    D['y3'] = b.groupby('trade_date').x3.mean()
    D = D.sort_index()
    D['prem3'] = D.prem.rolling(3, min_periods=2).mean()

    def rank_last(w: np.ndarray) -> float:
        w = w[~np.isnan(w)]
        return float((w <= w[-1]).mean()) if len(w) >= ENV_MIN_DAYS else np.nan

    D['rank'] = D.prem3.rolling(ENV_WINDOW, min_periods=1).apply(rank_last, raw=True)
    D['level'] = np.select([D['rank'] <= 1 / 3, D['rank'] > 2 / 3], ['cold', 'hot'], 'mid')
    D.loc[D['rank'].isna(), 'level'] = None
    done = D.dropna(subset=['y3', 'level'])
    summ = done.groupby('level').y3.agg(['mean', 'size'])
    return D, summ


def returns_rows(stk: pd.DataFrame, supa: Supa, last_day: pd.Timestamp) -> list[dict]:
    radar = supa.select_all('theme_radar_daily', {'select': 'trade_date,theme_name,category'})
    if not radar:
        return []
    rd = pd.DataFrame(radar)
    dates = sorted(set(rd.trade_date))
    lu = supa.select_all('limitUpReasons', {
        'select': 'pick_date,themes', 'pick_date': f'gte.{dates[0]}', 'order': 'pick_date.asc'})
    theme_codes: dict[tuple[str, str], set[str]] = {}
    for day in lu:
        for t in day.get('themes') or []:
            theme_codes[(day['pick_date'], t.get('name', ''))] = {
                s['code'] for s in t.get('stocks') or [] if s.get('code')}
    x = stk.dropna(subset=['x3'])
    x = x[x.buyable]
    by_day = {d: g.set_index('code').x3 for d, g in x.groupby('trade_date')}
    now = int(time.time() * 1000)
    rows: list[dict] = []
    for d in dates:
        ts = pd.Timestamp(d)
        if ts > last_day or ts not in by_day:
            continue
        xs = by_day[ts]
        day_rows = rd[rd.trade_date == d]
        kinds = {
            'main': day_rows[day_rows.category.isin(MAIN_CATS)].theme_name,
            'new': day_rows[day_rows.category == 'new'].theme_name,
        }
        for kind, names in kinds.items():
            codes = set().union(*[theme_codes.get((d, n), set()) for n in names]) if len(names) else set()
            v = xs[xs.index.isin(codes)]
            if len(v) > 0:
                rows.append({'trade_date': d, 'list_kind': kind, 'n_stocks': int(len(v)),
                             'excess_3d': round(float(v.mean()), 4), 'created_at': now})
        zt_codes = set(x[(x.trade_date == ts) & (x.zt == 1)].code)
        v = xs[xs.index.isin(zt_codes)]
        if len(v) > 0:
            rows.append({'trade_date': d, 'list_kind': 'all_zt', 'n_stocks': int(len(v)),
                         'excess_3d': round(float(v.mean()), 4), 'created_at': now})
    return rows


def main() -> None:
    dry = '--dry-run' in sys.argv
    supa = Supa(*load_env())
    con = connect_duckdb()
    try:
        stk = load_stocks(con)
    finally:
        con.close()
    last_day = stk.trade_date.max()
    print(f'本地行情截至 {last_day.date()}，个股行数 {len(stk)}')

    D, summ = env_table(stk)
    print('环境收益表（今日涨停股 次日开盘买持3日 超额%）：')
    print(summ.round(3).to_string())
    done = D.dropna(subset=['y3', 'level'])
    version = date.today().isoformat()
    now = int(time.time() * 1000)
    env_rows = [{
        'version': version, 'kind': 'env', 'bucket_key': f'level={lv}', 'bucket': {'level': lv},
        'prob': round(float(r['mean']), 4), 'sample_n': int(r['size']),
        'data_from': done.index.min().date().isoformat(), 'data_to': done.index.max().date().isoformat(),
        'created_at': now,
    } for lv, r in summ.iterrows()]

    ret = returns_rows(stk, supa, last_day)
    print(f'收益对账：{len(ret)} 行')
    if dry:
        print('dry-run，不写库')
        return
    supa.upsert('theme_radar_calib', env_rows, 'version,kind,bucket_key')
    if ret:
        supa.upsert('theme_radar_returns', ret, 'trade_date,list_kind')
    print(f'已写入：环境收益表 {len(env_rows)} 档（版本 {version}），收益对账 {len(ret)} 行')


if __name__ == '__main__':
    print(f'== 题材雷达周度任务 {datetime.now(timezone.utc).isoformat()} ==')
    main()
