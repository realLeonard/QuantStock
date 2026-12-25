'use client';

import React, { useState } from 'react';
import { useAppStore } from '@/store';
import PageHeader from '@/components/ui/PageHeader';
import DetailBackBar from '@/components/ui/DetailBackBar';
import type {
  ThemeRadarList,
  ThemeRadarOverview,
  ThemeRadarDaySummary,
  ThemeRadarDetail,
  ThemeRadarRow,
  ThemeRadarEnv,
  ThemeRadarEnvLevel,
  ThemeRadarReconcile,
  ThemeRadarReturn,
  ThemeRadarCalibBin,
} from '@quantstock/types';
import s from './ThemeRadarView.module.css';

const PAGE_DESC =
  '收盘后统计当日涨停题材：哪些题材明天大概率还热、哪些新题材可能发酵、哪些在降温。' +
  '只预报热度，不是买入信号。';

const LEVEL_LABEL: Record<ThemeRadarEnvLevel, string> = { cold: '偏冷', mid: '中性', hot: '偏热' };
const LEVEL_CLS: Record<ThemeRadarEnvLevel, string> = {
  cold: s.levelCold,
  mid: s.levelMid,
  hot: s.levelHot,
};
const LEVEL_HINT: Record<ThemeRadarEnvLevel, string> = {
  cold: '昨日涨停股今日表现偏弱，历史上这种环境追涨亏得相对少',
  mid: '打板赚钱效应一般',
  hot: '打板赚钱效应强，但历史上越热追涨越容易亏',
};

/** 新冒头题材平均发酵率（研究基准） */
const FERMENT_BASE_PCT = 17;
const LADDER_INLINE = 4;

const pct = (v: number | null | undefined, digits = 0): string =>
  v === null || v === undefined ? '-' : `${(v * 100).toFixed(digits)}%`;
const signed = (v: number | null | undefined, digits = 2): string =>
  v === null || v === undefined ? '-' : `${v > 0 ? '+' : ''}${v.toFixed(digits)}%`;

// ===== 入口 =====
export default function ThemeRadarView() {
  const {
    themeRadarList,
    currentRadarDate,
    setCurrentRadarDate,
    themeRadarDetail,
    loadThemeRadarDetail,
  } = useAppStore();

  function handleSelect(date: string) {
    setCurrentRadarDate(date);
    loadThemeRadarDetail(date);
  }

  if (currentRadarDate) {
    return (
      <DetailView
        date={currentRadarDate}
        detail={themeRadarDetail?.trade_date === currentRadarDate ? themeRadarDetail : null}
        onBack={() => setCurrentRadarDate(null)}
      />
    );
  }
  return <ListView list={themeRadarList} onSelect={handleSelect} />;
}

// ===== 列表页 =====
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 交易日（北京时间日期字符串）按 UTC 解析，避免本地时区把日期挪一天 */
function dayOf(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}
const weekdayOf = (date: string): string => WEEKDAYS[dayOf(date).getUTCDay()];
const mmdd = (date: string): string => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;

/** 所在周的周一日期，用作分组键 */
function weekKey(date: string): string {
  const d = dayOf(date);
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

interface WeekGroup {
  key: string;
  days: ThemeRadarDaySummary[];
}

function groupByWeek(days: ThemeRadarDaySummary[]): WeekGroup[] {
  const groups: WeekGroup[] = [];
  for (const d of days) {
    const key = weekKey(d.trade_date);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.days.push(d);
    else groups.push({ key, days: [d] });
  }
  return groups;
}

function ListView({
  list,
  onSelect,
}: {
  list: ThemeRadarList | null;
  onSelect: (date: string) => void;
}) {
  const days = list?.days ?? [];
  return (
    <>
      <PageHeader title="题材雷达" desc={PAGE_DESC} />
      {!list || days.length === 0 ? (
        <div className={s.empty}>暂无数据（每个交易日复盘完成后自动生成）</div>
      ) : (
        <>
          <Overview overview={list.overview} onSelect={onSelect} />
          <div className={s.sectionTitle}>
            每日榜单
            <span className={s.sectionDesc}>只在交易日生成，周末和节假日不出榜</span>
          </div>
          <div className={s.list}>
            {groupByWeek(days).map((g) => (
              <div key={g.key} className={s.weekGroup}>
                <div className={s.weekHead}>
                  {mmdd(g.days[g.days.length - 1].trade_date)} – {mmdd(g.days[0].trade_date)}
                  <span className={s.weekCount}>{g.days.length} 个交易日</span>
                </div>
                {g.days.map((d) => (
                  <DayCard key={d.trade_date} day={d} onSelect={onSelect} />
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function DayCard({ day, onSelect }: { day: ThemeRadarDaySummary; onSelect: (date: string) => void }) {
  return (
    <div className={s.card} onClick={() => onSelect(day.trade_date)}>
      <div className={s.cardLeft}>
        <span className={s.cardDate}>{day.trade_date}</span>
        <span className={s.cardWeekday}>{weekdayOf(day.trade_date)}</span>
        {day.level && (
          <span className={`${s.levelTag} ${LEVEL_CLS[day.level]}`} title="追涨环境">
            {LEVEL_LABEL[day.level]}
          </span>
        )}
      </div>
      <div className={s.cardBody}>
        <div className={s.cardLine}>
          <span className={s.cardLabel}>主线 {day.main_count}</span>
          {day.main.length === 0 ? (
            <span className={s.cardNone}>无</span>
          ) : (
            day.main.map((m) => (
              <span key={m.name} className={s.chip}>
                {m.name}
                {m.aging && <span className={s.chipAging}>老</span>}
                <b>{pct(m.p)}</b>
              </span>
            ))
          )}
          {day.main_count > day.main.length && <span className={s.cardMore}>等</span>}
        </div>
        <div className={s.cardLine}>
          <span className={s.cardLabel}>新方向 {day.new_count}</span>
          {day.fresh.length === 0 ? (
            <span className={s.cardNone}>无</span>
          ) : (
            day.fresh.map((m) => (
              <span key={m.name} className={`${s.chip} ${s.chipNew}`}>
                {m.name}
                <b title="未来 3 日发酵概率">{pct(m.p)}</b>
              </span>
            ))
          )}
          <span className={s.cardCooling}>降温 {day.cooling_count}</span>
        </div>
      </div>
      <span className={s.cardArrow}>查看 →</span>
    </div>
  );
}

// ===== 列表页 · 近期总览 =====
function Overview({
  overview,
  onSelect,
}: {
  overview: ThemeRadarOverview;
  onSelect: (date: string) => void;
}) {
  const { main_hit: mh, ferment, env_trend: trend } = overview;
  const latestEnv = trend[trend.length - 1];
  return (
    <div className={s.overview}>
      <div className={s.tiles}>
        <div className={s.tile}>
          <div className={s.tileLabel}>
            明日主线 · 近 {mh.days} 个交易日
            {overview.calib_alarm && <span className={s.tileAlarm}>⚠️ 近期失准</span>}
          </div>
          <div className={s.tileValue}>{pct(mh.actual)}</div>
          <div className={s.tileSub}>
            实际延续率；预测均值 {pct(mh.predicted)}（{mh.n} 个题材）
          </div>
        </div>
        <div className={s.tile}>
          <div className={s.tileLabel}>新方向发酵率 · 近 60 个交易日</div>
          <div className={s.tileValue}>{pct(ferment.rate)}</div>
          <div className={s.tileSub}>
            {ferment.n} 个新冒头题材；历史基准 {pct(ferment.base)}
          </div>
        </div>
        <div className={s.tile}>
          <div className={s.tileLabel}>
            追涨环境
            {latestEnv?.level && (
              <span className={`${s.levelTag} ${LEVEL_CLS[latestEnv.level]}`}>
                {LEVEL_LABEL[latestEnv.level]}
              </span>
            )}
          </div>
          <div className={s.tileValue}>{signed(latestEnv?.prem_3d)}</div>
          <div className={s.tileSub}>近 3 日昨涨停股平均涨幅</div>
          <Sparkline points={trend} />
        </div>
      </div>
      <HeatGrid overview={overview} onSelect={onSelect} />
    </div>
  );
}

const SPARK_W = 240;
const SPARK_H = 40;

/** 追涨环境走势：单条折线 + 0 轴，悬停看每日数值 */
function Sparkline({ points }: { points: ThemeRadarOverview['env_trend'] }) {
  const pts = points.filter((p) => p.prem_3d !== null) as { trade_date: string; prem_3d: number }[];
  if (pts.length < 2) return null;
  const vals = pts.map((p) => p.prem_3d);
  const lo = Math.min(0, ...vals);
  const hi = Math.max(0, ...vals);
  const span = hi - lo || 1;
  const x = (k: number): number => (k / (pts.length - 1)) * SPARK_W;
  const y = (v: number): number => SPARK_H - 2 - ((v - lo) / span) * (SPARK_H - 4);
  const path = pts.map((p, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(p.prem_3d).toFixed(1)}`).join('');
  const step = SPARK_W / pts.length;
  return (
    <div className={s.spark}>
      <svg width="100%" viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none">
        <line x1={0} x2={SPARK_W} y1={y(0)} y2={y(0)} className={s.sparkZero} />
        <path d={path} className={s.sparkLine} />
        {pts.map((p, k) => (
          <rect key={p.trade_date} x={x(k) - step / 2} y={0} width={step} height={SPARK_H} fill="transparent">
            <title>{`${p.trade_date}：${signed(p.prem_3d)}`}</title>
          </rect>
        ))}
      </svg>
      <div className={s.sparkAxis}>
        <span>{pts[0].trade_date.slice(5)}</span>
        <span>近 {pts.length} 个交易日</span>
        <span>{pts[pts.length - 1].trade_date.slice(5)}</span>
      </div>
    </div>
  );
}

/** 涨停家数 → 热度深浅（单一红色，由浅到深） */
function heatCls(zt: number): string {
  if (zt >= 15) return s.heat4;
  if (zt >= 8) return s.heat3;
  if (zt >= 5) return s.heat2;
  if (zt >= 3) return s.heat1;
  return s.heat0;
}

const CAT_LABEL: Record<ThemeRadarRow['category'], string> = {
  new: '新冒头',
  active: '发酵中',
  aging: '老题材',
  cooling: '降温',
};

function HeatGrid({
  overview,
  onSelect,
}: {
  overview: ThemeRadarOverview;
  onSelect: (date: string) => void;
}) {
  const { heat_dates: dates, heat } = overview;
  if (heat.length === 0) return null;
  return (
    <div className={s.heatWrap}>
      <div className={s.heatTitle}>
        题材热度 · 近 {dates.length} 个交易日
        <span className={s.sectionDesc}>
          格子里是当日涨停家数，颜色越深越热；「新」= 当日为新冒头；空白 = 当日未入榜（不足 3 家且不在降温名单）
        </span>
      </div>
      <div className={s.heatScroll}>
        <table className={s.heatTable}>
          <thead>
            <tr>
              <th className={s.heatName}>题材</th>
              {dates.map((d) => (
                <th key={d} className={s.heatDate} onClick={() => onSelect(d)} title="查看当日榜单">
                  <div>{d.slice(5)}</div>
                  <div className={s.heatWeekday}>{weekdayOf(d)}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {heat.map((row) => (
              <tr key={row.name}>
                <td className={s.heatName}>{row.name}</td>
                {row.cells.map((c, k) => (
                  <td key={dates[k]} className={s.heatTd}>
                    {c && (
                      <div
                        className={`${s.heatCell} ${heatCls(c.zt)}`}
                        title={`${row.name} · ${dates[k]}：${c.zt} 家涨停（${CAT_LABEL[c.category]}）`}
                      >
                        {c.zt}
                        {c.category === 'new' && <span className={s.heatNew}>新</span>}
                      </div>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ===== 详情页 =====
function DetailView({
  date,
  detail,
  onBack,
}: {
  date: string;
  detail: ThemeRadarDetail | null;
  onBack: () => void;
}) {
  const title = `题材雷达 · ${date}`;
  if (!detail) {
    return (
      <>
        <DetailBackBar onBack={onBack} title={title} />
        <div className={s.empty}>加载中…</div>
      </>
    );
  }
  const main = detail.themes
    .filter((t) => t.category === 'active' || t.category === 'aging')
    .sort((a, b) => (b.p_continue ?? 0) - (a.p_continue ?? 0) || b.zt_count - a.zt_count);
  const fresh = detail.themes
    .filter((t) => t.category === 'new')
    .sort((a, b) => (b.p_ferment ?? 0) - (a.p_ferment ?? 0) || b.zt_count - a.zt_count);
  const cooling = detail.themes
    .filter((t) => t.category === 'cooling')
    .sort((a, b) => b.peak5 - a.peak5);

  return (
    <div className={s.detail}>
      <DetailBackBar onBack={onBack} title={title} />
      {detail.reconcile.drift.alarm && <DriftBanner drift={detail.reconcile.drift} />}
      <Hero
        date={date}
        env={detail.env}
        counts={{ main: main.length, fresh: fresh.length, cooling: cooling.length }}
      />

      <Section
        tone="main"
        title="明日主线"
        count={main.length}
        desc="今日 ≥3 家涨停的持续题材，按「明日仍 ≥3 家涨停」的概率排序"
      >
        {main.length === 0 ? (
          <div className={s.emptySmall}>今日没有符合条件的题材</div>
        ) : (
          <div className={s.themeGrid}>
            {main.map((r) => (
              <ThemeCard key={r.theme_name} row={r} mode="main" />
            ))}
          </div>
        )}
      </Section>

      <Section
        tone="new"
        title="新方向"
        count={fresh.length}
        desc={`今日 ≥3 家涨停、前 5 日几乎没有涨停的题材。新题材平均只有 ${FERMENT_BASE_PCT}% 能发酵（未来 3 日中至少 2 日仍有 ≥2 家涨停），进度条上的竖线即这条 ${FERMENT_BASE_PCT}% 基准`}
      >
        {fresh.length === 0 ? (
          <div className={s.emptySmall}>今日没有新冒头题材</div>
        ) : (
          <div className={s.themeGrid}>
            {fresh.map((r) => (
              <ThemeCard key={r.theme_name} row={r} mode="new" />
            ))}
          </div>
        )}
      </Section>

      <Section
        tone="cool"
        title="降温名单"
        count={cooling.length}
        desc="前 5 日单日峰值 ≥6 家、今日 ≤2 家；数字为「前 5 日峰值 → 今日」涨停家数，仅作信息，不代表卖出"
      >
        {cooling.length === 0 ? (
          <div className={s.emptySmall}>今日没有明显降温的题材</div>
        ) : (
          <div className={s.coolList}>
            {cooling.map((t) => (
              <div
                key={t.theme_name}
                className={s.coolItem}
                title={`前 5 日峰值 ${t.peak5} 家 → 今日 ${t.zt_count} 家`}
              >
                <span className={s.coolName}>{t.theme_name}</span>
                <span className={s.coolNums}>
                  <span className={s.coolPeak}>{t.peak5}</span>
                  <span className={s.coolArrow}>↘</span>
                  <span className={s.coolNow}>{t.zt_count}</span>
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      <ReconcileSection rec={detail.reconcile} returns={detail.returns} />
    </div>
  );
}

function DriftBanner({ drift }: { drift: ThemeRadarReconcile['drift'] }) {
  return (
    <div className={s.driftBanner}>
      ⚠️ 近期失准：近 20 个交易日预测延续率 {pct(drift.predicted)}，实际 {pct(drift.actual)}（样本 {drift.n}）。
      概率仅供参考，下月重算概率表后会自动修正。
    </div>
  );
}

// ===== 顶部头图：日期 + 追涨环境 + 当日概况 =====
function Hero({
  date,
  env,
  counts,
}: {
  date: string;
  env: ThemeRadarEnv | null;
  counts: { main: number; fresh: number; cooling: number };
}) {
  const hasEnv = env !== null && env.prem_3d !== null;
  const level = hasEnv ? env.level : null;
  return (
    <div className={`${s.hero} ${level ? HERO_CLS[level] : ''}`}>
      <div className={s.heroTop}>
        <div className={s.heroDate}>
          <span className={s.heroDay}>{mmdd(date)}</span>
          <span className={s.heroWeek}>
            {date.slice(0, 4)} · {weekdayOf(date)}
          </span>
        </div>
        <div className={s.heroStats}>
          <HeroStat label="明日主线" value={counts.main} tone="main" />
          <HeroStat label="新方向" value={counts.fresh} tone="new" />
          <HeroStat label="降温" value={counts.cooling} tone="cool" />
        </div>
      </div>

      <div className={s.envBox}>
        {!hasEnv ? (
          <div className={s.envHint}>追涨环境：当日复盘数据缺失，暂无</div>
        ) : (
          <>
            <div className={s.envMain}>
              <span className={s.envLabel}>追涨环境</span>
              {level ? (
                <span className={`${s.envBadge} ${LEVEL_CLS[level]}`}>{LEVEL_LABEL[level]}</span>
              ) : (
                <span className={s.envBadge}>样本不足</span>
              )}
              <span className={s.envValue}>{signed(env.prem_3d)}</span>
              <span className={s.envMeta}>
                近 3 日昨涨停股平均涨幅
                {env.pct_rank !== null && ` · 近半年 ${pct(env.pct_rank)} 分位`}
              </span>
            </div>
            {env.pct_rank !== null && <RankMeter rank={env.pct_rank} />}
            {level && <div className={s.envHint}>{LEVEL_HINT[level]}</div>}
            <div className={s.envHist}>
              {env.hist_excess_3d !== null && env.hist_days !== null
                ? `历史同档：今日涨停股次日开盘买入持 3 日，平均相对全市场 ${signed(env.hist_excess_3d)}（${env.hist_days} 天，数据截至 ${env.hist_as_of ?? '-'}）`
                : '历史同档收益：本地行情数据尚未推送'}
            </div>
          </>
        )}
      </div>

      <div className={s.heroNotice}>
        <span className={s.heroNoticeIcon}>i</span>
        热度 ≠ 收益：研究显示，次日开盘买入热门题材的涨停股整体跑输大盘，题材连续 10 天以上时追涨收益最差。
        本页只告诉你「哪里还热」，买不买需要自己结合盘面判断。
      </div>
    </div>
  );
}

const HERO_CLS: Record<ThemeRadarEnvLevel, string> = {
  cold: s.heroCold,
  mid: s.heroMid,
  hot: s.heroHot,
};

function HeroStat({ label, value, tone }: { label: string; value: number; tone: SectionTone }) {
  return (
    <div className={`${s.heroStat} ${TONE_CLS[tone]}`}>
      <span className={s.heroStatValue}>{value}</span>
      <span className={s.heroStatLabel}>{label}</span>
    </div>
  );
}

/** 近半年分位刻度条：三段（偏冷 / 中性 / 偏热）+ 当前位置 */
function RankMeter({ rank }: { rank: number }) {
  const left = `${Math.min(100, Math.max(0, rank * 100))}%`;
  return (
    <div className={s.meter} title={`近半年分位 ${pct(rank)}`}>
      <div className={s.meterTrack}>
        <span className={s.meterCold} />
        <span className={s.meterMid} />
        <span className={s.meterHot} />
        <span className={s.meterDot} style={{ left }} />
      </div>
      <div className={s.meterLabels}>
        <span>偏冷</span>
        <span>中性</span>
        <span>偏热</span>
      </div>
    </div>
  );
}

// ===== 区块 =====
type SectionTone = 'main' | 'new' | 'cool' | 'rec';
const TONE_CLS: Record<SectionTone, string> = {
  main: s.toneMain,
  new: s.toneNew,
  cool: s.toneCool,
  rec: s.toneRec,
};

function Section({
  tone,
  title,
  count,
  desc,
  children,
}: {
  tone: SectionTone;
  title: string;
  count?: number;
  desc: string;
  children: React.ReactNode;
}) {
  return (
    <section className={`${s.sec} ${TONE_CLS[tone]}`}>
      <div className={s.secHead}>
        <span className={s.secMark} />
        <h3 className={s.secTitle}>{title}</h3>
        {count !== undefined && <span className={s.secCount}>{count}</span>}
      </div>
      <div className={s.secDesc}>{desc}</div>
      {children}
    </section>
  );
}

// ===== 题材卡片 =====
function ThemeCard({ row, mode }: { row: ThemeRadarRow; mode: 'main' | 'new' }) {
  const [open, setOpen] = useState(false);
  const p = mode === 'main' ? row.p_continue : row.p_ferment;
  const items = row.ladder.slice(0, LADDER_INLINE);
  const rest = row.zt_count - items.length;
  return (
    <div className={s.themeCard}>
      <div className={s.themeHead}>
        <div className={s.themeTitle}>
          <span className={s.themeName}>{row.theme_name}</span>
          {row.category === 'aging' && <span className={s.agingTag}>老题材</span>}
        </div>
        <div className={s.themeProb}>
          <span className={s.themeProbValue}>{pct(p)}</span>
          <span className={s.themeProbLabel}>{mode === 'main' ? '明日延续' : '3 日发酵'}</span>
        </div>
      </div>
      <div className={s.probTrack}>
        <span className={s.probFill} style={{ width: `${Math.round((p ?? 0) * 100)}%` }} />
        {mode === 'new' && (
          <span
            className={s.probBase}
            style={{ left: `${FERMENT_BASE_PCT}%` }}
            title={`新题材平均发酵率 ${FERMENT_BASE_PCT}%`}
          />
        )}
      </div>
      <div className={s.themeMeta}>
        <span>
          今日涨停 <b>{row.zt_count}</b> 家
        </span>
        <span className={s.metaDot} />
        <span>
          连续 <b>{row.streak}</b> 天
        </span>
        {row.height > 1 && (
          <>
            <span className={s.metaDot} />
            <span>
              最高 <b>{row.height}</b> 板
            </span>
          </>
        )}
        {row.sample_n !== null && <span className={s.sampleN}>样本 {row.sample_n}</span>}
      </div>
      <div className={s.ladder}>
        {items.map((l) => (
          <span key={l.code} className={s.stock} title={l.keyword || undefined}>
            {l.name}
            {l.boards > 1 && <em className={s.boards}>{l.boards}板</em>}
          </span>
        ))}
        {rest > 0 && <span className={s.ladderMore}>等 {row.zt_count} 家</span>}
      </div>
      {row.catalyst_text && <div className={s.catalyst}>{row.catalyst_text}</div>}
      {row.category === 'aging' && (
        <div className={s.agingNote}>连续 ≥10 天的老题材：热度常延续，但历史上追涨收益最差</div>
      )}
      {row.ladder.length > 0 && (
        <button type="button" className={s.expandBtn} onClick={() => setOpen(!open)}>
          {open ? '收起梯队 ▴' : `查看完整梯队（${row.ladder.length}）▾`}
        </button>
      )}
      {open && (
        <div className={s.ladderFull}>
          {row.ladder.map((l) => (
            <div key={l.code} className={s.ladderRow}>
              <div className={s.ladderLine}>
                <span className={s.ladderName}>
                  {l.name}
                  <i>{l.code}</i>
                </span>
                <span className={l.boards > 1 ? s.ladderBoardsHot : s.ladderBoards}>
                  {l.boards > 1 ? `${l.boards}板` : '首板'}
                </span>
                <span className={s.ladderTime}>{l.time}</span>
              </div>
              {l.keyword && <div className={s.ladderKw}>{l.keyword}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ===== 对账 =====
/** A 股习惯：涨红跌绿 */
function retCls(v: number | null): string {
  if (v === null || v === 0) return '';
  return v > 0 ? s.up : s.down;
}

function CalibBars({ title, bins }: { title: string; bins: ThemeRadarCalibBin[] }) {
  return (
    <div>
      <div className={s.calibTitle}>{title}</div>
      {bins.length === 0 ? (
        <div className={s.emptySmall}>暂无已兑现样本</div>
      ) : (
        bins.map((b) => (
          <div key={b.label} className={s.calibRow}>
            <span className={s.calibLabel}>{b.label}</span>
            <div className={s.calibBars}>
              <div className={s.calibBar}>
                <span className={s.calibPred} style={{ width: `${Math.round(b.predicted * 100)}%` }} />
                <em>{pct(b.predicted)}</em>
              </div>
              <div className={s.calibBar}>
                <span className={s.calibAct} style={{ width: `${Math.round(b.actual * 100)}%` }} />
                <em>{pct(b.actual)}</em>
              </div>
            </div>
            <span className={s.calibN}>{b.n}</span>
          </div>
        ))
      )}
    </div>
  );
}

function avgReturn(returns: ThemeRadarReturn[], kind: ThemeRadarReturn['list_kind']) {
  const rs = returns.filter((r) => r.list_kind === kind).slice(0, 20);
  if (rs.length === 0) return null;
  return { days: rs.length, v: rs.reduce((acc, r) => acc + r.excess_3d, 0) / rs.length };
}

function ReconcileSection({ rec, returns }: { rec: ThemeRadarReconcile; returns: ThemeRadarReturn[] }) {
  const kinds: { key: ThemeRadarReturn['list_kind']; label: string }[] = [
    { key: 'main', label: '明日主线涨停股' },
    { key: 'new', label: '新方向涨停股' },
    { key: 'all_zt', label: '全部涨停股（对照）' },
  ];
  const latestReturn = returns[0]?.trade_date;
  return (
    <Section
      tone="rec"
      title="对账"
      desc="用之后的真实数据检验预测；历史预测冻结不改，偏差只用于每月重算概率表"
    >
      <div className={s.recTiles}>
        <div className={s.recTile}>
          <div className={s.recLabel}>上一交易日的明日主线</div>
          {rec.prev ? (
            <>
              <div className={s.recValue}>
                {rec.prev.hit}
                <small> / {rec.prev.n} 个延续</small>
              </div>
              <div className={s.recSub}>
                {rec.prev.trade_date} · 按概率预期 {rec.prev.expected.toFixed(1)} 个
              </div>
            </>
          ) : (
            <div className={s.emptySmall}>暂无</div>
          )}
        </div>
        <div className={s.recTile}>
          <div className={s.recLabel}>新方向发酵率 · 近 60 日</div>
          {rec.ferment.rate === null ? (
            <div className={s.emptySmall}>暂无已兑现样本</div>
          ) : (
            <>
              <div className={s.recValue}>{pct(rec.ferment.rate)}</div>
              <div className={s.recSub}>
                {rec.ferment.n} 个新冒头 · 基准 {pct(rec.ferment.base)}
              </div>
            </>
          )}
        </div>
        <div className={s.recTile}>
          <div className={s.recLabel}>收益对账 · 次日开盘买持 3 日（近 20 日均值）</div>
          {kinds.map((k) => {
            const a = avgReturn(returns, k.key);
            return (
              <div key={k.key} className={s.retRow}>
                <span>{k.label}</span>
                {a ? (
                  <b className={retCls(a.v)}>{signed(a.v)}</b>
                ) : (
                  <span className={s.recSub}>数据未更新</span>
                )}
              </div>
            );
          })}
          {latestReturn && <div className={s.recSub}>本地行情 · 截至 {latestReturn}</div>}
        </div>
      </div>

      <div className={s.calibWrap}>
        <div className={s.calibHead}>
          <span className={s.calibHeadTitle}>延续概率校准</span>
          <span className={s.legend}>
            <i className={s.legendPred} />
            预测均值
          </span>
          <span className={s.legend}>
            <i className={s.legendAct} />
            实际延续
          </span>
          <span className={s.calibHeadNote}>右侧数字为样本数</span>
        </div>
        <div className={s.calibGrid}>
          <CalibBars title="近 20 个交易日" bins={rec.rolling20} />
          <CalibBars title="近 60 个交易日" bins={rec.rolling60} />
        </div>
      </div>
    </Section>
  );
}
