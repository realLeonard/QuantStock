// ===== 用户角色 =====
export type UserRole = 'viewer' | 'editor' | 'admin' | 'member';

// ===== 后台用户 =====
export interface AdminUser {
  id: string;
  username: string;
  password_hash: string;
  role: UserRole;
  created_at: number; // Unix 时间戳（毫秒）
  subscription_expires_at: number | null; // 订阅到期时间（UTC 毫秒），仅 member 使用，NULL 不受限
}

// ===== 登录会话（存 sessionStorage）=====
export interface SessionUser {
  username: string;
  role: UserRole;
  subscription_expires_at?: number | null; // 可选：兼容旧 sessionStorage 数据
}

// ===== 会员订阅 =====
export type SubscriptionPlan = 'month' | 'quarter' | 'year';
export type SubscriptionOrderStatus = 'claimed' | 'confirmed' | 'rejected';

export interface SubscriptionOrder {
  id: string;
  phone: string;
  user_id: string | null; // 新用户下单时为空，管理员确认建号后回填
  plan: SubscriptionPlan;
  price: number;
  status: SubscriptionOrderStatus;
  note: string | null;
  created_at: number;          // UTC 毫秒
  confirmed_at: number | null; // UTC 毫秒
}

export const SUBSCRIPTION_PLANS: Record<SubscriptionPlan, { label: string; price: number; days: number }> = {
  month: { label: '月卡', price: 99, days: 31 },
  quarter: { label: '季卡', price: 269, days: 92 },
  year: { label: '年卡', price: 999, days: 366 },
};

// 订阅到期时 Hono API 返回的错误码，前端据此跳转续费页
export const ERR_SUBSCRIPTION_EXPIRED = 'SUBSCRIPTION_EXPIRED';

// 单会话互踢时 Hono API 返回的错误码，前端据此强制登出
export const ERR_SESSION_KICKED = 'SESSION_KICKED';

// ===== 登录日志 =====
export interface LoginLog {
  id: string;
  user_id: string | null; // 失败登录（用户不存在）时为空
  username: string;
  role: UserRole | null;
  login_at: number; // UTC 毫秒
  ip: string | null;
  ip_region: string | null;
  user_agent: string | null;
  browser: string | null;
  os: string | null;
  device_type: string | null;
  success: boolean;
  fail_reason: string | null;
}

// 登录日志风险等级：high=疑似共用（24h 跨地区 / 单日高频多 IP），watch=关注（跨省），normal=正常
export type LoginRiskLevel = 'high' | 'watch' | 'normal';

// 登录日志 30 天风险聚合（按账号）
export interface LoginLogSummary {
  username: string;
  role: UserRole | null;
  login_count: number;
  distinct_ips: number;
  distinct_regions: number;
  distinct_devices: number;
  last_login_at: number;
  risk_level: LoginRiskLevel;
  risk_reasons: string[]; // 命中的风险规则描述，normal 时为空
}

// ===== 股票高亮类型 =====
export type StockHighlight = '' | 'red' | 'orange';

// ===== 股票记录 =====
export interface Stock {
  id: string;
  theme_id: string;
  code: string;
  name: string;
  cat1: string;
  cat2: string;
  cat3: string;
  relation: string;
  stars: number;        // 1-5
  highlight: StockHighlight;
  sort_order: number | null; // 爬虫导入时赋值，保持图片显示顺序；手动创建时为 null
}

// ===== 创建/更新股票的输入类型（不含 id 和 theme_id） =====
export type StockInput = Omit<Stock, 'id' | 'theme_id'>;

// ===== 投资主题（含嵌套股票列表） =====
export interface Theme {
  id: string;
  name: string;
  overview: string;
  created_at: number;          // Unix 时间戳（毫秒）
  updated_at: number;          // 最后更新时间（毫秒），爬虫导入时同步 created_at，手动创建时为当前时间
  sort_order: number | null;   // 前15条主题的排序序号，其余为 null
  title_color: string | null;  // 主题名称颜色（'red' 或 null）
  stocks: Stock[];             // 嵌套股票，来自 themeStocks 表
}

// ===== 创建/更新主题的输入类型 =====
export type ThemeInput = {
  name: string;
  overview: string;
};

// ===== Supabase 原始行（与数据库表结构一致） =====
export interface ThemeRow {
  id: string;
  name: string;
  overview: string;
  created_at: number;
  updated_at: number;
  sort_order: number | null;
  title_color: string | null;
  themeStocks?: StockRow[];
}

export interface StockRow {
  id: string;
  theme_id: string;
  code: string;
  name: string;
  cat1: string;
  cat2: string;
  cat3: string;
  relation: string;
  stars: number;
  highlight: StockHighlight;
  sort_order: number | null;
}

// ===== 每日早报 =====
export type ReportType = 'trading' | 'weekly';

export interface DailyReport {
  id: string;
  report_date: string;      // 'YYYY-MM-DD'
  report_type: ReportType;  // 'trading' | 'weekly'
  content: string;          // 完整报告 Markdown
  summary: string;          // 今日一句话
  created_at: number;       // UTC 毫秒
  review_result?: ReviewResult | null;              // T-1 板块 + 个股回测结果
  recommended_sectors?: ReviewSectorPick[] | null;  // Claude 抽取的关注板块（原始）
  avoid_sectors?: ReviewSectorPick[] | null;        // Claude 抽取的规避板块（原始）
}

// ===== 早报板块回测结果 =====
export interface ReviewStock {
  name: string;
  code?: string | null;
  change_pct?: number;
  close?: number;
  unmapped?: boolean;
  hit?: boolean;
  error?: string;
}

export interface ReviewSectorPick {
  text: string;
  matched: string;
  stocks: string[];
}

export interface ReviewSector {
  text: string;
  matched: string | null;
  type?: 'concept' | 'industry';
  change_pct?: number;
  close?: number;
  unmapped?: boolean;
  hit?: boolean;
  error?: string;
  stocks: ReviewStock[];
  stock_hit?: number;
  stock_total?: number;
  excess_pct?: number;
  hit_basis?: 'excess' | 'absolute';
}

export interface ReviewResult {
  target_date: string;
  hs300_pct: number | null;
  watch: ReviewSector[];
  avoid: ReviewSector[];
  hit_count: number;
  total_mapped: number;
  hit_rate: string;
  stock_hit_count?: number;
  stock_total?: number;
  stock_hit_rate?: string;
  thresholds?: { sector: number; stock: number };
}

// ===== 市场涨跌家数 =====
export interface MarketBreadth {
  id: string;
  trade_date: string;   // 'YYYY-MM-DD'
  rise: number;
  fall: number;
  flat: number;
  limit_up: number;
  limit_down: number;
  created_at: number;
}

// ===== App 端用户（C 端，区别于后台 AdminUser） =====
export type PlanType = 'free' | 'trial' | 'monthly' | 'quarterly' | 'yearly';

export interface AppUser {
  id: string;
  auth_id: string;          // 关联 Supabase Auth UID
  nickname: string | null;
  avatar_url: string | null;
  phone: string | null;
  wechat_openid: string | null;
  plan_type: PlanType;
  plan_expired_at: number | null; // UTC 毫秒，null=永久或免费
  last_login_at: number | null;
  created_at: number;             // UTC 毫秒
}

// ===== 用户行为事件 =====
export interface UserEvent {
  id: string;
  user_id: string | null;
  event_type: string;
  target_id: string | null;
  duration_ms: number | null;
  platform: string | null;
  created_at: number;
}

// ===== 用户反馈 =====
export interface UserFeedback {
  id: string;
  user_id: string | null;
  content: string;
  contact: string | null;
  platform: string | null;
  created_at: number;
}

// ===== App 版本管理 =====
export interface AppVersionControl {
  id: string;
  version: string;
  is_force_update: boolean;
  value_desc: string;
  created_at: number;
}

// ===== App 全局配置 =====
export interface AppConfig {
  key: string;
  value: string;
  updated_at: number;
}

// ===== AI 结构化分析 =====
export interface AiAnalysisMainTheme {
  name: string;                // "CPO/光模块"
  strength: '强' | '中' | '弱';
  logic: string;               // 逻辑解读
  leader_stocks: string[];     // 龙头股
  related_data: string;        // 关联数据
  continuation: string;        // 持续性判断
}

export interface AiAnalysisSignal {
  type: string;                // "机构抢筹" | "游资接力" | "主力撤退" | "新题材" | "风险"
  content: string;
}

export interface AiAnalysisOutlook {
  direction: '偏多' | '中性' | '偏空';
  focus_areas: string[];       // 关注方向
  risk_warnings: string[];     // 风险提示
}

export interface AiAnalysis {
  headline: string;            // 一句话结论
  sentiment_stage: string;     // "升温" | "高潮" | "退潮" | "冰点" | "修复"
  sentiment_score: number;     // 1-10 情绪温度
  main_themes: AiAnalysisMainTheme[];
  signals: AiAnalysisSignal[];
  outlook: AiAnalysisOutlook;
  full_text: string;           // 完整文字版（供推送）
  // v2 兼容字段（v2 分析会带 version='v2'，此时可转为 AiAnalysisV2）
  version?: 'v2';
}

// ===== AI v2 结构化分析（spec 6.2）=====
export interface AiAnalysisV2Sentiment {
  score: number;
  stage: string;               // 升温/分歧/高潮/退潮/冰点/修复
  width_conclusion: string;
  ladder_conclusion: string;
  profit_conclusion: string;
  style_conclusion: string;
  summary: string;
}

export interface AiAnalysisV2FundPicture {
  dashboard_conclusion: string;
  migration: string;
  inst_summary: string;
  hot_money_summary: string;
  margin_summary?: string;          // 两融解读（融资余额 + 杠杆资金动向）
}

// 两融数据（dailyReview.margin_data）
// 数据源：akshare.stock_margin_account_info()（两市合计融资余额）
export interface MarginData {
  trade_date: string;                // 'YYYY-MM-DD'（实际取到的最新交易日，通常 T-1）
  total_balance: number | null;      // 两市合计融资余额（亿）
  daily_change: number | null;       // 日变化（亿）
  change_5d: number[];               // 近5日变化（亿）
  consecutive_days: number;          // 连续净增(+)或净减(-)天数
  balance_percentile_1y: number | null;  // 1年历史分位（0-100）
}

export interface AiAnalysisV2ImportantNews {
  segment: 'pre_market' | 'intraday' | 'post_market';
  time: string;                // HH:MM
  headline: string;
  summary: string;
  driven: string[];
  level: string;               // A/B
}

export interface AiAnalysisV2NextDaySignals {
  label: string;               // 延续概率高/分歧加剧/退潮概率高/信号不足
  evidence: string[];
  suggestion: string;
}

export interface AiAnalysisV2MainTheme {
  name: string;
  strength: string;            // 强/中/弱
  stage: string;               // 启动/主升D2/主升D3/分歧/退潮
  days: number;
  leader_ladder: string;
  catalyst: string;
  today_performance: string;
  divergence_signals: string[];
  next_day_signals: AiAnalysisV2NextDaySignals;
}

export interface AiAnalysisV2LadderView {
  height: string;
  promotion: string;
  broken: string;
  new_promotions: string;
}

export interface AiAnalysisV2RiskAlert {
  type: string;
  content: string;
}

export interface AiAnalysisV2BattlePlan {
  position_level: string;
  mode: string;
  focus_stocks: string[];
  avoid_list: string[];
  key_observations: string[];
}

export interface AiAnalysisV2YesterdayVerify {
  summary: string;
  hit_items: string[];
  miss_items: string[];
}

export interface AiAnalysisV2 {
  version: 'v2';
  headline: string;
  sentiment: AiAnalysisV2Sentiment;
  fund_picture: AiAnalysisV2FundPicture;
  important_news: AiAnalysisV2ImportantNews[];
  main_themes: AiAnalysisV2MainTheme[];
  ladder_view: AiAnalysisV2LadderView;
  risk_alerts: AiAnalysisV2RiskAlert[];
  battle_plan: AiAnalysisV2BattlePlan;
  yesterday_verify: AiAnalysisV2YesterdayVerify;
}

// ===== 游资席位匹配动向（v2 新增）=====
export interface HotMoneyMove {
  nickname: string;            // 孙哥 / 章盟主 ...
  tier: number;
  stock_code: string;
  stock_name: string;
  direction: 'buy' | 'sell';
  amount: number;
}

// ===== 资讯预筛项（v2 新增，AI 输入）=====
export interface FilteredNewsItem {
  cls_id: string | null;
  title: string;
  summary: string;
  level: string;
  url: string;
  published_at: number;
  published_bj: string;
  segment: 'pre_market' | 'intraday' | 'post_market';
}

// ===== 每日复盘 =====
export interface DailyReview {
  id: string;
  report_date: string;                        // 'YYYY-MM-DD'
  market_overview: Record<string, unknown> | null;
  market_sentiment: Record<string, unknown> | null;
  hot_stocks: Record<string, unknown>[] | null;
  limit_up_ladder: Record<string, unknown>[] | null;
  dragon_tiger: Record<string, unknown>[] | null;
  industry_distribution: Record<string, unknown>[] | null;
  limit_industry_distribution: Record<string, unknown>[] | null;
  sector_fund_flow: Record<string, unknown> | null;
  stock_fund_flow: Record<string, unknown> | null;
  ths_hot_stocks: Record<string, unknown>[] | null;
  ths_hot_concepts: Record<string, unknown>[] | null;
  ths_hot_industries: Record<string, unknown>[] | null;
  limit_analysis: Record<string, unknown> | null;
  ai_summary: string | null;
  ai_analysis: AiAnalysis | AiAnalysisV2 | null;
  filtered_news?: FilteredNewsItem[] | null;   // v2 新增：资讯预筛
  hot_money_moves?: HotMoneyMove[] | null;     // v2 新增：游资动向
  margin_data?: MarginData | null;             // v2 新增：两融数据
  status: string;                             // success / partial / failed
  created_at: number;                         // UTC 毫秒
}

// ===== 韭研公社涨停原因「今日异动」=====
export interface LimitUpReasonStock {
  board: string;                  // 板数文案："首板" / "5天4板" / "4连板" 等
  code: string;                   // 6位代码
  name: string;                   // 个股名
  time: string;                   // 涨停时间 HH:MM
  float_mv: number | null;        // 流通市值（亿元）
  turnover_amt: number | null;    // 成交额（亿元）
  keyword: string;                // 涨停关键词（个股独立）
}
export interface LimitUpReasonTheme {
  name: string;              // 板块名（如 "算力"）
  count: number;             // 板块涨停数（如 "算力*11" 的 11）
  stocks: LimitUpReasonStock[];
}
export interface LimitUpReasons {
  id: string;
  pick_date: string;         // 'YYYY-MM-DD'
  themes: LimitUpReasonTheme[];
  raw_image_url: string | null;
  source: string;            // 'jiuyan'
  created_at: number;
}

// ===== 近期思路和方向（单条记录，id='singleton'）=====
export interface RecentInsights {
  id: string;
  thoughts: string;
  focus_direction: string;
  updated_at: number;
}

// ===== 每日掘金板块个股 =====
export interface GoldStock {
  code: string;
  name: string;
  comment?: string;
}
export interface GoldSector {
  name: string;
  stocks: GoldStock[];
}
export interface DailyGoldPick {
  id: string;
  pick_date: string;           // 'YYYY-MM-DD'
  sectors: GoldSector[];
  source_type: 'auto' | 'manual';
  created_at: number;
  updated_at: number;
}

// ===== 板块预测信号 =====
export type SectorSignal = 'strong_buy' | 'buy' | 'hold' | 'sell' | 'watch' | 'avoid' | 'risk';

// ===== 市场情绪阶段 =====
export type MarketEmotionPhase = 'strong' | 'neutral' | 'weak' | 'extreme';

// ===== 板块每日评分（sector_scores 表行）=====
export interface SectorScore {
  id: string;
  trade_date: string;               // 'YYYY-MM-DD'
  sector_name: string;
  // v3 评分维度
  stealth_fund_score: number;       // 资金暗流(0-100, 权重30%)
  momentum_score: number;           // 量价蓄势(0-100, 权重25%)
  pattern_score: number;            // 模式匹配(0-100, 权重20%)
  catalyst_score: number;           // 催化剂(0-100, 权重15%)
  risk_adjustment: number;          // 风险修正(-5~0)
  stage_coefficient: number;        // 阶段系数(×0.7~1.2)
  market_emotion_phase: MarketEmotionPhase;
  time_horizon: string;             // 中期布局3-5天/短期机会1-3天/持有观察/建议离场
  // 总分与排名
  total_score: number;
  rank: number;
  signal: SectorSignal;
  // 生命周期
  stage: string;                    // 萌芽/启动/发酵/主升/分歧/退潮/观察
  confidence: number;               // 0-1
  risk_reason: string | null;
  leading_stock: string | null;
  market_env: string | null;
  // 复盘
  next_day_actual: number | null;
  prediction_hit: boolean | null;
  created_at: number;
}

// ===== 板块每日快照（sector_daily 表行）=====
export interface SectorDaily {
  id: string;
  sector_name: string;
  trade_date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  change_pct: number;
  volume: number;
  turnover: number;
  amplitude: number;
  turnover_rate: number;
  main_net_inflow: number;
  main_net_inflow_pct: number;
  super_large_net: number;
  large_net: number;
  medium_net: number;
  small_net: number;
  fund_leading_stock: string | null;
  created_at: number;
}

// ===== 板块关联图谱（sector_rotation_map 表行）=====
export interface SectorRotationMap {
  id: string;
  source_sector: string;
  target_sector: string;
  relation_type: string;            // 'chain' | 'corr'
  weight: number;
  description: string | null;
}

// ===== 板块预测列表摘要（前端聚合）=====
export interface SectorPredictionSummary {
  trade_date: string;
  market_emotion_phase: MarketEmotionPhase;
  total_count: number;
  strong_buy_count: number;
  buy_count: number;
  sell_count: number;
  hold_count: number;
  watch_count: number;
  avoid_count: number;
  avg_score: number;
  max_score: number;
  avg_confidence: number;
  stage_counts: Record<string, number>;
  top_sectors: Array<{
    sector_name: string;
    signal: string;
    total_score: number;
    stage: string;
    leading_stock: string | null;
  }>;
}

// ===== 板块字典（sector_master 表）=====
export interface SectorMaster {
  id: string;
  name: string;
  bk_code: string;
  stock_count: number;
  change_pct: number;
  leading_stock: string;
  is_active: boolean;
  created_at: number;
  updated_at: number;
}

// ===== 股票代码字典（stockCodes 表）=====
export interface StockCode {
  code: string;
  name: string;
  exchange: string;
  board: string;
  created_at: number;
}

// ===== API 统一响应结构 =====
export interface ApiResponse<T = void> {
  data?: T;
  error?: string;
}

// ===== 仪表盘统计 =====
export interface DashboardStats {
  themeCount: number;
  stockCount: number;
  highlightCount: number;
  avgStars: string;
}

// 财联社文章正文（GET /api/news/cls/:id/content，实时抓取不落库）
export type NewsArticleBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; src: string };

// ===== 题材雷达（板块预测 v4，docs/sector-prediction-v4.md） =====

/** 题材分类：新冒头 / 发酵中 / 老题材（连续>=10天）/ 降温 */
export type ThemeRadarCategory = 'new' | 'active' | 'aging' | 'cooling';

/** 追涨环境三档 */
export type ThemeRadarEnvLevel = 'cold' | 'mid' | 'hot';

export interface ThemeRadarLadderItem {
  code: string;
  name: string;
  boards: number;
  board_text: string;
  time: string;
  keyword: string;
}

/** theme_radar_daily 表行 */
export interface ThemeRadarRow {
  trade_date: string;               // 'YYYY-MM-DD'
  theme_name: string;
  category: ThemeRadarCategory;
  zt_count: number;
  streak: number;
  prev5_sum: number;
  peak5: number;
  height: number;
  leader_code: string | null;
  leader_name: string | null;
  ladder: ThemeRadarLadderItem[];
  p_continue: number | null;        // 明日仍>=3家涨停概率
  p_ferment: number | null;         // 未来3日发酵概率（仅新冒头）
  sample_n: number | null;
  calib_version: string | null;
  catalyst_text: string | null;
  actual_next_zt: number | null;
  hit: boolean | null;
  ferment_hit: boolean | null;
  created_at: number;
  updated_at: number;
}

/** theme_radar_env 表行 */
export interface ThemeRadarEnv {
  trade_date: string;
  prem_1d: number | null;
  prem_3d: number | null;
  pct_rank: number | null;
  level: ThemeRadarEnvLevel | null;
  hist_excess_3d: number | null;
  hist_days: number | null;
  hist_as_of: string | null;
  drift_n: number | null;
  drift_gap: number | null;
  calib_ok: string | null;          // 'ok' = 未失准；null = 近期失准
  created_at: number;
}

/** theme_radar_returns 表行（本地周度推送） */
export interface ThemeRadarReturn {
  trade_date: string;
  list_kind: 'main' | 'new' | 'all_zt';
  n_stocks: number;
  excess_3d: number;
  created_at: number;
}

/** 日期列表项 */
/** 列表卡片上展示的题材（主线：p=延续概率；新方向：p=发酵概率） */
export interface ThemeRadarPick {
  name: string;
  zt: number;
  p: number | null;
  aging: boolean;
}

export interface ThemeRadarDaySummary {
  trade_date: string;
  main_count: number;
  new_count: number;
  cooling_count: number;
  level: ThemeRadarEnvLevel | null;
  /** 主线前几名（按延续概率降序） */
  main: ThemeRadarPick[];
  /** 新方向前几名（按发酵概率降序） */
  fresh: ThemeRadarPick[];
}

/** 热度格子：一个题材在近 N 个交易日的涨停家数；null = 当日未入榜 */
export interface ThemeRadarHeatRow {
  name: string;
  cells: ({ zt: number; category: ThemeRadarCategory } | null)[];
}

export interface ThemeRadarOverview {
  /** 近 20 个已兑现交易日的明日主线：预测均值 vs 实际延续率 */
  main_hit: { days: number; n: number; predicted: number | null; actual: number | null };
  /** 近 60 个交易日新冒头题材的实际发酵率 */
  ferment: { n: number; rate: number | null; base: number };
  /** 最新交易日是否失准 */
  calib_alarm: boolean;
  /** 追涨环境走势（日期升序） */
  env_trend: { trade_date: string; prem_3d: number | null; level: ThemeRadarEnvLevel | null }[];
  /** 热度格子的日期列（升序） */
  heat_dates: string[];
  heat: ThemeRadarHeatRow[];
}

export interface ThemeRadarList {
  days: ThemeRadarDaySummary[];
  overview: ThemeRadarOverview;
}

/** 分档校准：预测 vs 实际 */
export interface ThemeRadarCalibBin {
  label: string;
  n: number;
  predicted: number;
  actual: number;
}

export interface ThemeRadarReconcile {
  /** 上一交易日榜单在今日的兑现情况 */
  prev: {
    trade_date: string;
    n: number;
    expected: number;               // 按概率加总的期望延续个数
    hit: number;                    // 实际延续个数
  } | null;
  rolling20: ThemeRadarCalibBin[];
  rolling60: ThemeRadarCalibBin[];
  ferment: { n: number; rate: number | null; base: number };
  drift: {
    n: number;
    predicted: number | null;
    actual: number | null;
    gap: number | null;
    alarm: boolean;
  };
}

/** GET /theme-radar/:date 响应 */
export interface ThemeRadarDetail {
  trade_date: string;
  env: ThemeRadarEnv | null;
  themes: ThemeRadarRow[];
  reconcile: ThemeRadarReconcile;
  returns: ThemeRadarReturn[];
}
