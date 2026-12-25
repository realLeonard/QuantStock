/**
 * 题材雷达 · 每日出榜 + 对账
 *
 * 用法：
 *   npx tsx index.ts                                   # 今天（北京时间）
 *   npx tsx index.ts --date 2026-12-24                 # 指定日期
 *   npx tsx index.ts --from 2026-03-02 --to 2026-12-24 --no-ai   # 回填区间（升序逐日）
 *
 * 流程（docs/sector-prediction-v4.md §4.1）：
 *   1. 读 limitUpReasons 全部历史（<= 目标日）建题材历史
 *   2. 确保当月概率表存在（不存在则用当月 1 日之前已实现的样本生成，冻结不改）
 *   3. 题材建档 + 分类 + 查概率
 *   4. 追涨环境（dailyReview.limit_analysis.premium_details）
 *   5. AI 催化（可选，失败不阻断）
 *   6. 写库：先删当日再插入（保留已有催化与 created_at）
 *   7. 对账：用最新数据回填近 5 个交易日的实际结果
 */

import * as dotenv from 'dotenv';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { callClaude } from '../zaobao/utils/claude-cli';
import {
  buildHistory,
  aggregateDay,
  featuresAt,
  classify,
  buildCalib,
  lookupContinue,
  lookupFerment,
  calibVersion,
  calibCutoff,
  outcomeAt,
  dailyPremium,
  computeEnv,
  computeDrift,
  ENV_WINDOW,
  DRIFT_DAYS,
  type DriftResult,
  type LimitUpDay,
  type ThemeHistory,
  type CalibRow,
  type ThemeCategory,
  type DayThemeStat,
  type EnvPoint,
  type LadderItem,
} from './lib';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../apps/web/.env.local') });
dotenv.config();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** AI 催化：每个榜单取前 N 个 */
const AI_TOP_N = 5;
/** 对账回看交易日数 */
const RECONCILE_LOOKBACK = 5;
/** 梯队最多存几只 */
const LADDER_MAX = 12;

interface Args {
  dates: string[] | null; // null = 今天
  from?: string;
  to?: string;
  noAi: boolean;
}

interface RadarRow {
  trade_date: string;
  theme_name: string;
  category: ThemeCategory;
  zt_count: number;
  streak: number;
  prev5_sum: number;
  peak5: number;
  height: number;
  leader_code: string | null;
  leader_name: string | null;
  ladder: LadderItem[];
  p_continue: number | null;
  p_ferment: number | null;
  sample_n: number | null;
  calib_version: string | null;
  catalyst_text: string | null;
  actual_next_zt: number | null;
  hit: boolean | null;
  ferment_hit: boolean | null;
  created_at: number;
  updated_at: number;
}

function beijingToday(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const val = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const noAi = argv.includes('--no-ai');
  const date = val('--date');
  const from = val('--from');
  const to = val('--to');
  for (const d of [date, from, to]) {
    if (d !== undefined && !DATE_RE.test(d)) throw new Error(`日期格式不正确：${d}`);
  }
  if (from || to) {
    if (!from || !to) throw new Error('--from 与 --to 必须同时提供');
    return { dates: [], from, to, noAi };
  }
  return { dates: [date ?? beijingToday()], noAi };
}

function getSupabase(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? '';
  const key = process.env.SUPABASE_SERVICE_KEY ?? '';
  if (!url || !key) throw new Error('缺少 SUPABASE_URL / SUPABASE_SERVICE_KEY 环境变量');
  return createClient(url, key);
}

// ===== 数据读取 =====

async function loadLimitUp(sb: SupabaseClient, to: string): Promise<LimitUpDay[]> {
  const out: LimitUpDay[] = [];
  const PAGE = 100;
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await sb
      .from('limitUpReasons')
      .select('pick_date, themes')
      .lte('pick_date', to)
      .order('pick_date', { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(`读取 limitUpReasons 失败：${error.message}`);
    out.push(...((data ?? []) as LimitUpDay[]));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

interface PremiumRow {
  report_date: string;
  details: { change_pct?: number | null }[] | null;
}

async function loadPremiums(sb: SupabaseClient, to: string): Promise<PremiumRow[]> {
  const { data, error } = await sb
    .from('dailyReview')
    .select('report_date, details:limit_analysis->premium_details')
    .lte('report_date', to)
    .order('report_date', { ascending: true })
    .limit(2000);
  if (error) throw new Error(`读取 dailyReview 溢价失败：${error.message}`);
  return (data ?? []) as unknown as PremiumRow[];
}

async function loadCalib(sb: SupabaseClient, version: string): Promise<CalibRow[]> {
  const { data, error } = await sb
    .from('theme_radar_calib')
    .select('kind, bucket_key, bucket, prob, sample_n')
    .eq('version', version)
    .in('kind', ['continue', 'ferment']);
  if (error) throw new Error(`读取概率表失败：${error.message}`);
  return (data ?? []) as CalibRow[];
}

interface EnvCalib {
  version: string;
  level: string;
  prob: number;
  sample_n: number;
  data_to: string | null;
}

/** 环境收益表：取本地推送的最新版本 */
async function loadEnvCalib(sb: SupabaseClient): Promise<EnvCalib[]> {
  const { data: latest, error } = await sb
    .from('theme_radar_calib')
    .select('version')
    .eq('kind', 'env')
    .order('version', { ascending: false })
    .limit(1);
  if (error) throw new Error(`读取环境收益表失败：${error.message}`);
  if (!latest || latest.length === 0) return [];
  const version = (latest[0] as { version: string }).version;
  const { data, error: e2 } = await sb
    .from('theme_radar_calib')
    .select('version, bucket, prob, sample_n, data_to')
    .eq('kind', 'env')
    .eq('version', version);
  if (e2) throw new Error(`读取环境收益表失败：${e2.message}`);
  return ((data ?? []) as { version: string; bucket: { level?: string }; prob: number; sample_n: number; data_to: string | null }[])
    .map((r) => ({ version: r.version, level: r.bucket.level ?? '', prob: r.prob, sample_n: r.sample_n, data_to: r.data_to }));
}

// ===== 概率表 =====

/** 确保某月概率表存在；已存在则原样返回（冻结） */
async function ensureCalib(sb: SupabaseClient, history: ThemeHistory, version: string): Promise<CalibRow[]> {
  const existing = await loadCalib(sb, version);
  if (existing.length > 0) return existing;
  const cutoff = calibCutoff(version);
  const usable = history.dates.filter((d) => d < cutoff);
  if (usable.length < 2) return [];
  const rows = buildCalib(history, cutoff);
  if (rows.length === 0) return [];
  const now = Date.now();
  const payload = rows.map((r) => ({
    version,
    kind: r.kind,
    bucket_key: r.bucket_key,
    bucket: r.bucket,
    prob: r.prob,
    sample_n: r.sample_n,
    data_from: usable[0],
    data_to: usable[usable.length - 1],
    created_at: now,
  }));
  const { error } = await sb.from('theme_radar_calib').upsert(payload, { onConflict: 'version,kind,bucket_key' });
  if (error) throw new Error(`写入概率表失败：${error.message}`);
  console.log(`  概率表 ${version} 已生成：${rows.length} 档（数据 ${usable[0]} ~ ${usable[usable.length - 1]}）`);
  return rows;
}

// ===== 出榜 =====

function buildRows(history: ThemeHistory, day: LimitUpDay, calib: CalibRow[], version: string): RadarRow[] {
  const i = history.dates.indexOf(day.pick_date);
  if (i < 0) throw new Error(`历史中没有 ${day.pick_date}`);
  const todayStats = new Map<string, DayThemeStat>(aggregateDay(day).map((s) => [s.name, s]));
  const now = Date.now();
  const rows: RadarRow[] = [];
  for (const [name, series] of history.counts) {
    const f = featuresAt(series, i);
    const category = classify(f);
    if (!category) continue;
    const stat = todayStats.get(name);
    const isZt = category !== 'cooling';
    const pc = isZt ? lookupContinue(calib, f.cnt, f.streak) : null;
    const pf = category === 'new' ? lookupFerment(calib, f.cnt) : null;
    const ladder = (stat?.ladder ?? []).slice(0, LADDER_MAX);
    rows.push({
      trade_date: day.pick_date,
      theme_name: name,
      category,
      zt_count: f.cnt,
      streak: f.streak,
      prev5_sum: f.prev5,
      peak5: f.peak5,
      height: stat?.height ?? 0,
      leader_code: ladder[0]?.code ?? null,
      leader_name: ladder[0]?.name ?? null,
      ladder,
      p_continue: pc ? round4(pc.p) : null,
      p_ferment: pf ? round4(pf.p) : null,
      sample_n: (category === 'new' ? pf?.n : pc?.n) ?? null,
      calib_version: pc || pf ? version : null,
      catalyst_text: null,
      ...outcomeAt(series, i, category),
      created_at: now,
      updated_at: now,
    });
  }
  return rows;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

// ===== AI 催化 =====

async function loadNewsTitles(sb: SupabaseClient, prevDate: string, date: string): Promise<string[]> {
  const fromMs = Date.parse(`${prevDate}T15:00:00+08:00`);
  const toMs = Date.parse(`${date}T23:59:59+08:00`);
  const { data, error } = await sb
    .from('newsItems_cls')
    .select('title, level')
    .gte('published_at', fromMs)
    .lte('published_at', toMs)
    .order('published_at', { ascending: false })
    .limit(400);
  if (error) throw new Error(`读取快讯失败：${error.message}`);
  return ((data ?? []) as { title: string }[]).map((r) => r.title).filter(Boolean);
}

/** 让 AI 为前 N 个题材各写一句催化；失败返回空表，不阻断出榜 */
async function writeCatalysts(sb: SupabaseClient, rows: RadarRow[], prevDate: string): Promise<Map<string, string>> {
  const main = rows
    .filter((r) => r.category === 'active' || r.category === 'aging')
    .sort((a, b) => (b.p_continue ?? 0) - (a.p_continue ?? 0))
    .slice(0, AI_TOP_N);
  const fresh = rows
    .filter((r) => r.category === 'new')
    .sort((a, b) => (b.p_ferment ?? 0) - (a.p_ferment ?? 0))
    .slice(0, AI_TOP_N);
  const targets = [...main, ...fresh];
  if (targets.length === 0) return new Map();
  try {
    const date = rows[0].trade_date;
    const news = await loadNewsTitles(sb, prevDate, date);
    const themeLines = targets.map((r) => {
      const reasons = r.ladder
        .map((l) => l.keyword)
        .filter(Boolean)
        .slice(0, 6)
        .join('；');
      return `- ${r.theme_name}（今日涨停 ${r.zt_count} 家，连续 ${r.streak} 天）涨停原因：${reasons || '无'}`;
    });
    const prompt = [
      '你是 A 股短线资讯编辑。下面是今天的涨停题材及个股涨停原因，以及今天前后的财联社快讯标题。',
      '请为每个题材写一句话（不超过 40 字）说明今天的催化是什么：只依据给出的涨停原因和快讯，',
      '找不到明确催化就写「未见明确催化，资金驱动为主」。不要预测涨跌，不要给买卖建议。',
      '',
      '## 题材',
      ...themeLines,
      '',
      '## 快讯标题',
      ...news.slice(0, 300).map((t) => `- ${t}`),
      '',
      '只输出 JSON 对象，键为题材名（与上面完全一致），值为那一句话。',
    ].join('\n');
    const raw = callClaude(prompt, `theme-radar-${date}`, '只输出纯 JSON，不要代码块或其他文字。', 300_000);
    const json = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1);
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const out = new Map<string, string>();
    for (const r of targets) {
      const v = parsed[r.theme_name];
      if (typeof v === 'string' && v.trim()) out.set(r.theme_name, v.trim().slice(0, 120));
    }
    console.log(`  AI 催化：${out.size}/${targets.length} 个题材`);
    return out;
  } catch (e) {
    console.warn(`  [warn] AI 催化失败（不阻断出榜）：${(e as Error).message.slice(0, 300)}`);
    return new Map();
  }
}

// ===== 写库 =====

async function saveRows(sb: SupabaseClient, date: string, rows: RadarRow[]): Promise<void> {
  const { data: old, error: e1 } = await sb
    .from('theme_radar_daily')
    .select('theme_name, catalyst_text, created_at')
    .eq('trade_date', date);
  if (e1) throw new Error(`读取已有榜单失败：${e1.message}`);
  const oldMap = new Map(
    ((old ?? []) as { theme_name: string; catalyst_text: string | null; created_at: number }[]).map((r) => [r.theme_name, r]),
  );
  const merged = rows.map((r) => {
    const prev = oldMap.get(r.theme_name);
    return {
      ...r,
      catalyst_text: r.catalyst_text ?? prev?.catalyst_text ?? null,
      created_at: prev?.created_at ?? r.created_at,
    };
  });
  const { error: e2 } = await sb.from('theme_radar_daily').delete().eq('trade_date', date);
  if (e2) throw new Error(`清理当日榜单失败：${e2.message}`);
  if (merged.length === 0) return;
  const { error: e3 } = await sb.from('theme_radar_daily').insert(merged);
  if (e3) throw new Error(`写入榜单失败：${e3.message}`);
}

/** 失准检查：目标日之前 20 个交易日、已兑现的延续预测 */
async function checkDrift(sb: SupabaseClient, history: ThemeHistory, date: string): Promise<DriftResult> {
  const i = history.dates.indexOf(date);
  const past = history.dates.slice(Math.max(0, i - DRIFT_DAYS), i);
  if (past.length === 0) return computeDrift([]);
  const { data, error } = await sb
    .from('theme_radar_daily')
    .select('p_continue, hit')
    .in('trade_date', past)
    .limit(5000);
  if (error) throw new Error(`读取失准检查样本失败：${error.message}`);
  return computeDrift((data ?? []) as { p_continue: number | null; hit: boolean | null }[]);
}

async function saveEnv(
  sb: SupabaseClient,
  date: string,
  premiums: PremiumRow[],
  envCalib: EnvCalib[],
  drift: DriftResult,
): Promise<string> {
  const points: EnvPoint[] = premiums
    .filter((p) => p.report_date <= date)
    .slice(-(ENV_WINDOW + 5))
    .map((p) => ({ date: p.report_date, prem1d: dailyPremium(p.details) }));
  // 当日缺溢价数据时仍写一行（环境字段为空），保证失准状态与「已出榜」信号可被巡检读到
  const hasToday = points.length > 0 && points[points.length - 1].date === date;
  if (!hasToday) console.warn(`  [warn] dailyReview 没有 ${date} 的溢价数据，追涨环境留空`);
  const env = hasToday
    ? computeEnv(points)
    : { prem1d: null, prem3d: null, pctRank: null, level: null };
  const hist = env.level ? envCalib.find((c) => c.level === env.level) : undefined;
  const { error } = await sb.from('theme_radar_env').upsert(
    {
      trade_date: date,
      prem_1d: env.prem1d === null ? null : round4(env.prem1d),
      prem_3d: env.prem3d === null ? null : round4(env.prem3d),
      pct_rank: env.pctRank === null ? null : round4(env.pctRank),
      level: env.level,
      hist_excess_3d: hist ? round4(hist.prob) : null,
      hist_days: hist?.sample_n ?? null,
      hist_as_of: hist?.data_to ?? null,
      drift_n: drift.n,
      drift_gap: drift.gap === null ? null : round4(drift.gap),
      calib_ok: drift.alarm ? null : 'ok',
      created_at: Date.now(),
    },
    { onConflict: 'trade_date' },
  );
  if (error) throw new Error(`写入追涨环境失败：${error.message}`);
  if (!hasToday) return '无数据';
  return `${env.level ?? '样本不足'}（近3日溢价 ${env.prem3d?.toFixed(2) ?? '-'}%）`;
}

/** 对账：回填目标日之前 N 个交易日的实际结果 */
async function reconcile(sb: SupabaseClient, history: ThemeHistory, date: string): Promise<number> {
  const i = history.dates.indexOf(date);
  const past = history.dates.slice(Math.max(0, i - RECONCILE_LOOKBACK), i);
  if (past.length === 0) return 0;
  const { data, error } = await sb
    .from('theme_radar_daily')
    .select('trade_date, theme_name, category, actual_next_zt, hit, ferment_hit')
    .in('trade_date', past);
  if (error) throw new Error(`读取待对账榜单失败：${error.message}`);
  // 只回填到目标日为止的数据，避免回填区间时偷看未来
  const cut = i + 1;
  let updated = 0;
  for (const r of (data ?? []) as {
    trade_date: string;
    theme_name: string;
    category: ThemeCategory;
    actual_next_zt: number | null;
    hit: boolean | null;
    ferment_hit: boolean | null;
  }[]) {
    const series = (history.counts.get(r.theme_name) ?? []).slice(0, cut);
    const o = outcomeAt(series, history.dates.indexOf(r.trade_date), r.category);
    if (o.actual_next_zt === r.actual_next_zt && o.hit === r.hit && o.ferment_hit === r.ferment_hit) continue;
    const { error: e2 } = await sb
      .from('theme_radar_daily')
      .update({ ...o, updated_at: Date.now() })
      .eq('trade_date', r.trade_date)
      .eq('theme_name', r.theme_name);
    if (e2) throw new Error(`对账回填失败：${e2.message}`);
    updated++;
  }
  return updated;
}

// ===== 主流程 =====

async function runDate(
  sb: SupabaseClient,
  all: LimitUpDay[],
  premiums: PremiumRow[],
  envCalib: EnvCalib[],
  date: string,
  noAi: boolean,
): Promise<void> {
  console.log(`\n=== 题材雷达 ${date} ===`);
  const upto = all.filter((d) => d.pick_date <= date);
  const day = upto.find((d) => d.pick_date === date);
  if (!day) throw new Error(`limitUpReasons 没有 ${date} 的数据（快讯采集可能未完成）`);
  const history = buildHistory(upto);
  const version = calibVersion(date);
  const calib = await ensureCalib(sb, history, version);
  const rows = buildRows(history, day, calib, version);
  // 当日行不带未来结果（回填区间时 history 已截断到当日，这里只是保险）
  for (const r of rows) {
    r.actual_next_zt = null;
    r.hit = null;
    r.ferment_hit = null;
  }
  if (!noAi && calib.length > 0) {
    const i = history.dates.indexOf(date);
    const prevDate = i > 0 ? history.dates[i - 1] : date;
    const cats = await writeCatalysts(sb, rows, prevDate);
    for (const r of rows) r.catalyst_text = cats.get(r.theme_name) ?? null;
  }
  await saveRows(sb, date, rows);
  const n = await reconcile(sb, history, date);
  const drift = await checkDrift(sb, history, date);
  const envText = await saveEnv(sb, date, premiums, envCalib, drift);
  const count = (c: ThemeCategory) => rows.filter((r) => r.category === c).length;
  console.log(
    `  入榜 ${rows.length} 个：发酵中 ${count('active')} / 老题材 ${count('aging')} / 新冒头 ${count('new')} / 降温 ${count('cooling')}`,
  );
  console.log(`  追涨环境：${envText}；对账回填 ${n} 行；概率表 ${calib.length > 0 ? version : '无（样本不足）'}`);
  const gapText = drift.gap === null ? '-' : `${(drift.gap * 100).toFixed(1)}pp`;
  console.log(`  失准检查：样本 ${drift.n}，偏差 ${gapText}${drift.alarm ? ' ⚠️ 近期失准' : ''}`);
}

async function main(): Promise<void> {
  const args = parseArgs();
  const sb = getSupabase();
  const to = args.to ?? (args.dates as string[])[0];
  const all = await loadLimitUp(sb, to);
  const premiums = await loadPremiums(sb, to);
  const envCalib = await loadEnvCalib(sb);
  const dates = args.from
    ? all.map((d) => d.pick_date).filter((d) => d >= (args.from as string) && d <= to)
    : (args.dates as string[]);
  if (dates.length === 0) throw new Error('区间内没有 limitUpReasons 数据');
  for (const date of dates) {
    await runDate(sb, all, premiums, envCalib, date, args.noAi);
  }
  console.log('\n题材雷达完成');
}

main().catch((e: unknown) => {
  console.error(`题材雷达失败：${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
