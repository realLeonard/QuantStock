"""
财联社新闻采集脚本（newsItems_cls 表专用）
执行方式：python scripts/zaobao/python/cls_news_collector.py

采集来源（按写入优先级）：
  1. 热门文章排行榜   /v2/article/hot/list              → 分类: 热门
  2. A股频道深度文章  /v3/depth/home/assembled/1003     → 分类: 深度（top_article + depth_list，复用单次请求）
  3. 头条频道深度文章  /v3/depth/home/assembled/1000     → 分类: 深度（top_article + depth_list，复用单次请求）
  4. 环球频道深度文章  /v3/depth/home/assembled/1007     → 分类: 深度（top_article + depth_list，复用单次请求）
  5. 科创频道深度文章  /v3/depth/home/assembled/1111     → 分类: 深度（top_article + depth_list，复用单次请求）
  6. 财联社快讯        /v1/roll/get_roll_list（翻页）     → 分类: 快讯（失败回退 /api/cache）

时区：所有时间统一存为 UTC 毫秒（BIGINT）
去重：依赖数据库唯一索引（cls_id），首次写入定终身
"""

import os
import sys
import re
import json
import uuid
import time
import hashlib
import subprocess
import requests
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path

from dotenv import load_dotenv

# 加载环境变量（本地开发读 .env.local，CI 读系统环境变量）
project_root = Path(__file__).resolve().parents[3]
env_file = project_root / 'apps' / 'web' / '.env.local'
if env_file.exists():
    load_dotenv(env_file)
else:
    load_dotenv()

from supabase import create_client, Client

# 交易日历公共模块
sys.path.insert(0, str(project_root / 'scripts' / 'shared'))
from trading_calendar import is_trading_day


# ===== 常量 =====
RETENTION_DAYS     = 7    # 保留最近7天数据
DEPTH_WINDOW_HOURS = 24   # A股深度文章时间窗口（小时）
FLASH_WINDOW_HOURS = 4    # 快讯时间窗口（小时）
FLASH_RN           = 50   # 快讯每页取条数
FLASH_MAX_PAGES    = 12   # 快讯最多翻页数（12×50 条足够覆盖 4h 窗口）
DEPTH_TAKE         = 20   # 深度文章取前N条再过滤
DEPTH_TOP_TAKE     = 10   # 头条取前N条

# 通用请求 headers
HEADERS = {
    'User-Agent': (
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) '
        'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    ),
    'Referer': 'https://www.cls.cn/depth?id=1003',
}

# 报告类识别正则（宽匹配，不限前缀）
REPORT_PATTERN = re.compile(r'早报|午报|晚报|周报|周末要闻|新闻精选|全球要闻')

# 提醒类关键词
REMINDER_TITLE_KEYWORDS   = ['投资日历']
REMINDER_SUBJECT_KEYWORDS = ['提醒电报']

# 快讯标题/摘要清洗正则（顺序执行，清洗无效前缀）
FLASH_CLEAN_PATTERNS = [
    re.compile(r'^财联社\d+月\d+日电[，,]\s*'),  # 财联社3月23日电，
    re.compile(r'^据报道[，,]\s*'),
    re.compile(r'^据悉[，,]\s*'),
    re.compile(r'^消息称[，,]\s*'),
    re.compile(r'^【[^】]*】\s*'),               # 【标签】前缀（无独立title时去掉）
]

# 快讯摘要括号内容清洗（有独立title时使用）
FLASH_BRACKET_PATTERN = re.compile(r'【[^】]*】')


# ===== 工具函数 =====

def now_utc_ms() -> int:
    """当前 UTC 毫秒时间戳"""
    return int(time.time() * 1000)


def ctime_to_ms(ctime: int) -> int:
    """财联社 ctime（Unix 秒）→ UTC 毫秒"""
    return ctime * 1000


def cutoff_ms(hours: int) -> int:
    """hours 小时前的 UTC 毫秒（采集时间窗口下限）"""
    return int((time.time() - hours * 3600) * 1000)


def retention_cutoff_ms() -> int:
    """RETENTION_DAYS 天前的 UTC 毫秒（清理用）"""
    return int((time.time() - RETENTION_DAYS * 86400) * 1000)


# ===== 预警 =====

def send_alert(msg: str) -> None:
    """双保险预警：stderr 输出（触发 GitHub Actions 邮件）+ Bark 推送"""
    print(f'[ALERT] {msg}', file=sys.stderr)
    bark_key = os.environ.get('BARK_KEY', '').strip()
    if bark_key:
        try:
            requests.get(
                f'https://api.day.app/{bark_key}/财联社采集预警/{msg}',
                timeout=5
            )
        except Exception:
            pass


# ===== 环境变量检查 =====

def check_env() -> None:
    """启动时检查必要环境变量，缺失则输出明确错误并退出"""
    missing = []

    has_url = any(os.environ.get(k) for k in [
        'SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL'
    ])
    if not has_url:
        missing.append('SUPABASE_URL')

    has_key = any(os.environ.get(k) for k in [
        'SUPABASE_SERVICE_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY'
    ])
    if not has_key:
        missing.append('SUPABASE_ANON_KEY')

    if missing:
        print(f'[ERROR] 缺少必要环境变量: {missing}', file=sys.stderr)
        sys.exit(1)


# ===== Supabase 连接 =====

def get_supabase_client() -> Client:
    url = os.environ.get('SUPABASE_URL') or os.environ.get('NEXT_PUBLIC_SUPABASE_URL')
    key = (
        os.environ.get('SUPABASE_SERVICE_KEY') or os.environ.get('SUPABASE_SERVICE_ROLE_KEY') or
        os.environ.get('SUPABASE_ANON_KEY') or
        os.environ.get('NEXT_PUBLIC_SUPABASE_ANON_KEY')
    )
    return create_client(url, key)


def connect_supabase_with_retry(max_retries: int = 3) -> Client:
    """连接 Supabase，失败自动重试，超过次数则预警退出"""
    for i in range(max_retries):
        try:
            sb = get_supabase_client()
            sb.table('newsItems_cls').select('id').limit(1).execute()
            return sb
        except Exception as e:
            print(f'  [supabase] 连接失败 ({i + 1}/{max_retries}): {e}')
            if i < max_retries - 1:
                time.sleep(5)
    send_alert('Supabase 连接失败，重试3次后仍无法连接')
    sys.exit(1)


# ===== sign 生成 =====

# 财联社固定公共参数（所有带 sign 的接口都包含）
_BASE_PARAMS = {'app': 'CailianpressWeb', 'os': 'web', 'sv': '8.4.6'}


def generate_sign(extra_params: dict | None = None) -> str:
    """
    财联社 sign 生成算法（从 JS bundle 逆向）：
      1. 合并公共参数与业务参数
      2. 按 key 字母升序排列，拼接为 k=v&k2=v2（None 值跳过）
      3. SHA1(串) → 40 字符 hex（KjvB 模块）
      4. MD5(sha1_hex) → 32 字符 hex（aCH8 模块）= 最终 sign
    """
    params = {**_BASE_PARAMS, **(extra_params or {})}
    # None 值跳过，空字符串保留
    sorted_str = '&'.join(f'{k}={v}' for k, v in sorted(params.items()) if v is not None)
    sha1_hex = hashlib.sha1(sorted_str.encode('utf-8')).hexdigest()
    return hashlib.md5(sha1_hex.encode('utf-8')).hexdigest()


def fetch_sign() -> str:
    """生成当前 sign（无业务参数时为静态值）"""
    sign = generate_sign()
    print(f'  [sign] 动态生成: {sign}')
    return sign


def validate_sign(sign: str, max_retries: int = 3) -> bool:
    """
    用 hot/list 接口验证 sign 有效性。
    网络异常（超时/连接失败/非 JSON）属于偶发问题，退避重试；
    接口明确返回 errno != 0 才判定 sign 失效，不重试。
    """
    for attempt in range(1, max_retries + 1):
        try:
            r = requests.get(
                'https://www.cls.cn/v2/article/hot/list',
                headers=HEADERS,
                params={'app': 'CailianpressWeb', 'os': 'web', 'sv': '8.4.6', 'sign': sign},
                timeout=20
            )
            data = r.json()
        except Exception as e:
            print(f'  [sign] 验证请求失败（第 {attempt}/{max_retries} 次）: {e}')
            if attempt < max_retries:
                time.sleep(5 * attempt)
            continue
        valid = data.get('errno', -1) == 0 and bool(data.get('data'))
        if not valid:
            print(f'  [sign] 验证失败: errno={data.get("errno")}, data={bool(data.get("data"))}')
        return valid
    return False


# ===== 分类规则 =====

def detect_categories(
    title: str,
    subjects: list,
    level: str,
    base_categories: list
) -> list:
    """
    在 base_categories 基础上，根据规则追加分类标签
    支持多分类，同一条新闻可属于多个分类
    """
    cats = list(base_categories)

    # 报告类（早报/午报/晚报/周报/周末要闻）
    if REPORT_PATTERN.search(title) and '报告' not in cats:
        cats.append('报告')

    # 提醒类：标题含关键词
    if any(k in title for k in REMINDER_TITLE_KEYWORDS) and '提醒' not in cats:
        cats.append('提醒')

    # 提醒类：subjects 含提醒电报
    subject_names = [s.get('subject_name', '') for s in (subjects or [])]
    if any(k in subject_names for k in REMINDER_SUBJECT_KEYWORDS) and '提醒' not in cats:
        cats.append('提醒')


    return cats


# ===== 快讯标题清洗 =====

def clean_flash_title(content: str) -> str:
    """
    从快讯 content 提取标题：
    清洗无效前缀 → 截取前30个中文字符
    返回空字符串表示该条应被跳过
    """
    text = content.strip()
    for pattern in FLASH_CLEAN_PATTERNS:
        text = pattern.sub('', text).strip()

    if not text:
        return ''

    # 截取前30个中文字符（含标点，超出截断）
    chars = []
    zh_count = 0
    for ch in text:
        chars.append(ch)
        if '\u4e00' <= ch <= '\u9fff':
            zh_count += 1
        if zh_count >= 30:
            break

    return ''.join(chars).strip()


# ===== 写入数据库 =====

def upsert_news(sb: Client, items: list) -> tuple:
    """
    写入 newsItems_cls 表
    依赖数据库唯一索引（cls_id）自动去重，重复则捕获 23505 静默跳过
    返回 (inserted, skipped)
    """
    inserted, skipped = 0, 0
    for item in items:
        record = {
            'id':           str(uuid.uuid4()),
            'cls_id':       item.get('cls_id'),
            'title':        item['title'],
            'summary':      item.get('summary', ''),
            'categories':   item.get('categories', []),
            'level':        item.get('level', 'A'),
            'url':          item.get('url', ''),
            'published_at': item['published_at'],
            'created_at':   now_utc_ms(),
        }
        try:
            sb.table('newsItems_cls').insert(record).execute()
            inserted += 1
        except Exception as e:
            err = str(e).lower()
            if 'duplicate' in err or 'unique' in err or '23505' in err:
                skipped += 1
            else:
                print(f'  [db] 写入异常: {e}')
    return inserted, skipped


# ===== 数据清理 =====

def cleanup_old_news(sb: Client) -> None:
    """清理 RETENTION_DAYS 天前的旧数据，失败不阻断主流程"""
    cutoff = retention_cutoff_ms()
    try:
        sb.table('newsItems_cls').delete().lt('published_at', cutoff).execute()
        print(f'  [db] 已清理 {RETENTION_DAYS} 天前旧数据')
    except Exception as e:
        print(f'  [db] 清理失败（不影响采集）: {e}')


# ===== 三个采集来源 =====

def collect_hot() -> list:
    """来源一（最高优先级）：热门文章排行榜"""
    try:
        sign = generate_sign()
        r = requests.get(
            'https://www.cls.cn/v2/article/hot/list',
            headers=HEADERS,
            params={**_BASE_PARAMS, 'sign': sign},
            timeout=10
        )
        articles = r.json().get('data', [])
        items = []
        for art in articles:
            title = str(art.get('title') or '').strip()
            if not title:
                continue
            cls_id = str(art['id'])
            cats = detect_categories(title, [], '', ['热门'])
            items.append({
                'cls_id':       cls_id,
                'title':        title,
                'summary':      str(art.get('brief') or ''),
                'categories':   cats,
                'level':        'A',
                'url':          f'https://www.cls.cn/detail/{cls_id}',
                'published_at': ctime_to_ms(art['ctime']),
            })
        print(f'  [热门] 采集 {len(items)} 条')
        return items
    except Exception as e:
        print(f'  [热门] 采集失败: {e}')
        return []


def collect_depth(channel_id: int, label: str) -> tuple:
    """
    通用深度频道采集（top_article 头条 + depth_list 深度，复用单次请求）
    两类统一归入 '深度' 分类，同时走报告/提醒检测规则。
    返回 (top_items, depth_items)
    """
    try:
        sign = generate_sign()
        r = requests.get(
            f'https://www.cls.cn/v3/depth/home/assembled/{channel_id}',
            headers={**HEADERS, 'Referer': f'https://www.cls.cn/depth?id={channel_id}'},
            params={**_BASE_PARAMS, 'sign': sign},
            timeout=10
        )
        data = r.json()
        if data.get('errno', -1) != 0:
            print(f'  [{label}] API 异常: errno={data.get("errno")}')
            return [], []

        api_data = data.get('data') or {}

        def _parse_art(art: dict) -> dict | None:
            title = str(art.get('title') or '').strip()
            if not title:
                return None
            cls_id = str(art['id'])
            return {
                'cls_id':       cls_id,
                'title':        title,
                'summary':      str(art.get('brief') or ''),
                'categories':   detect_categories(title, [], '', ['深度']),
                'level':        'A',
                'url':          f'https://www.cls.cn/detail/{cls_id}',
                'published_at': ctime_to_ms(art['ctime']),
            }

        # --- 头条推荐（top_article，不限时间窗口）---
        top_raw = api_data.get('top_article') or []
        if not isinstance(top_raw, list):
            top_raw = [top_raw]   # 接口有时返回单个对象而非列表
        top_items = [item for art in top_raw[:DEPTH_TOP_TAKE]
                     if (item := _parse_art(art)) is not None]

        # --- 深度文章（depth_list，时间窗口过滤）---
        cutoff = cutoff_ms(DEPTH_WINDOW_HOURS)
        depth_items = [item for art in api_data.get('depth_list', [])[:DEPTH_TAKE]
                       if ctime_to_ms(art['ctime']) >= cutoff
                       and (item := _parse_art(art)) is not None]

        print(f'  [{label}-头条] 采集 {len(top_items)} 条（top_article，取前 {DEPTH_TOP_TAKE} 条）')
        print(f'  [{label}-文章] 采集 {len(depth_items)} 条（depth_list，取前 {DEPTH_TAKE} 条，{DEPTH_WINDOW_HOURS}h 窗口）')
        return top_items, depth_items
    except Exception as e:
        print(f'  [{label}] 采集失败: {e}')
        return [], []


def collect_depth_ashare() -> tuple:
    """来源二：A股频道深度文章（channel_id=1003）"""
    return collect_depth(1003, 'A股深度')


def collect_depth_top() -> tuple:
    """来源三：头条频道深度文章（channel_id=1000）"""
    return collect_depth(1000, '头条深度')


def collect_depth_global() -> tuple:
    """来源四：环球频道深度文章（channel_id=1007）"""
    return collect_depth(1007, '环球深度')


def collect_depth_tech() -> tuple:
    """来源五：科创频道深度文章（channel_id=1111）"""
    return collect_depth(1111, '科创深度')


def _parse_flash(art: dict, cutoff: int) -> dict | None:
    """单条快讯 → 入库字段；不在时间窗口、等级不够或标题为空返回 None"""
    pub_ms = ctime_to_ms(art['ctime'])
    if pub_ms < cutoff:
        return None

    cls_id   = str(art['id'])
    level    = str(art.get('level') or 'C')
    subjects = art.get('subjects') or []
    content  = str(art.get('content') or '').strip()
    raw_title = str(art.get('title') or '').strip()

    # 标题处理：有 title 直接用，否则从 content 提取
    if raw_title:
        title = raw_title
    else:
        title = clean_flash_title(content)
        if not title:
            return None  # 清洗后为空则跳过

    cats = detect_categories(title, subjects, level, ['快讯'])

    # 等级过滤：只保留 A/B，报告/提醒类不受限
    if level not in ('A', 'B') and '报告' not in cats and '提醒' not in cats:
        return None

    # 摘要清洗：统一去除【括号】内容和无效前缀
    summary = FLASH_BRACKET_PATTERN.sub('', content)
    for p in FLASH_CLEAN_PATTERNS:
        summary = p.sub('', summary)
    summary = summary.strip()

    return {
        'cls_id':       cls_id,
        'title':        title,
        'summary':      summary,
        'categories':   cats,
        'level':        level,
        'url':          str(art.get('shareurl') or ''),
        'published_at': pub_ms,
    }


def _fetch_flash_roll(cutoff: int) -> list:
    """
    带 sign 的滚动快讯接口，按 last_time 往前翻页直到覆盖整个时间窗口。
    /api/cache 只返回最新 20 条（约 20 分钟），每小时采一次会漏掉大部分快讯，
    所以以本接口为主。refresh_type=1 时 last_time 才生效（不带则永远返回最新一页）。
    接口返回 errno != 0 时抛异常，由调用方回退。
    """
    roll: list = []
    seen: set = set()
    last_time = int(time.time())
    for _ in range(FLASH_MAX_PAGES):
        params = {
            **_BASE_PARAMS,
            'rn': str(FLASH_RN),
            'last_time': str(last_time),
            'refresh_type': '1',
        }
        params['sign'] = generate_sign(params)
        r = requests.get(
            'https://www.cls.cn/v1/roll/get_roll_list',
            headers={**HEADERS, 'Referer': 'https://www.cls.cn/telegraph'},
            params=params,
            timeout=10
        )
        data = r.json()
        if str(data.get('errno')) != '0':
            raise RuntimeError(f'errno={data.get("errno")} msg={data.get("msg")}')
        page = (data.get('data') or {}).get('roll_data') or []
        fresh = [a for a in page if a.get('id') not in seen]
        if not fresh:
            break
        seen.update(a.get('id') for a in fresh)
        roll.extend(fresh)
        oldest = min(a['ctime'] for a in fresh)
        # 已翻到窗口之外，或时间不再往前（防止死循环）
        if ctime_to_ms(oldest) < cutoff or oldest >= last_time:
            break
        last_time = oldest
    return roll


def _fetch_flash_cache() -> list:
    """兜底：/api/cache 电报缓存（免 sign，只有最新 20 条）"""
    r = requests.get(
        'https://www.cls.cn/api/cache',
        headers={**HEADERS, 'Referer': 'https://www.cls.cn/telegraph'},
        params={'app': 'CailianpressWeb', 'name': 'telegraph', 'os': 'web', 'sv': '8.7.9'},
        timeout=10
    )
    return r.json().get('data', {}).get('roll_data', [])


def collect_flash() -> list:
    """来源四（最低优先级）：财联社快讯（滚动接口翻页，失败回退 /api/cache）"""
    try:
        cutoff = cutoff_ms(FLASH_WINDOW_HOURS)
        try:
            roll_data = _fetch_flash_roll(cutoff)
            source = '滚动接口'
        except Exception as e:
            # 注意：这里的提示不能含「采集失败」，否则巡检会当成采集报错
            print(f'  [快讯] 滚动接口异常（{e}），回退 /api/cache 最新 20 条')
            roll_data = _fetch_flash_cache()
            source = 'cache 兜底'
        items = []
        for art in roll_data:
            item = _parse_flash(art, cutoff)
            if item:
                items.append(item)
        print(
            f'  [快讯] 采集 {len(items)} 条（{source}，原始 {len(roll_data)} 条，'
            f'{FLASH_WINDOW_HOURS}h 窗口）'
        )
        return items
    except Exception as e:
        print(f'  [快讯] 采集失败: {e}')
        return []


LEGU_MARKET_ACTIVITY_URL = 'https://legulegu.com/stockdata/market-activity'
# 页面指标名 → marketBreadth 字段（只取精确匹配，"真实涨停""ST涨停"等不计入）
BREADTH_LABEL_MAP = {
    '上涨': 'rise', '下跌': 'fall', '平盘': 'flat',
    '涨停': 'limit_up', '跌停': 'limit_down',
}


def parse_legu_market_activity(html: str) -> tuple[str | None, dict]:
    """
    解析乐咕乐股「赚钱效应分析」页面，返回 (页面数据日期, 涨跌家数)。
    2026-12 页面改版后已没有 <table>，akshare 的 stock_market_activity_legu 用 read_html
    解析会报 "No tables found"，因此这里直接解析页面：
    优先取指标卡片（含平盘），卡片缺失的字段再从 meta description 补（description 不含平盘）。
    """
    structured = {'rise': 0, 'fall': 0, 'flat': 0, 'limit_up': 0, 'limit_down': 0}
    found: set[str] = set()

    # 1) 指标卡片：<span class="ma-metric-label">上涨</span><strong ...>1907</strong>
    card_pattern = (
        r'class="ma-metric-label">\s*([^<]+?)\s*</span>\s*'
        r'<strong[^>]*>\s*([\d,]+)\s*</strong>'
    )
    for label, value in re.findall(card_pattern, html):
        key = BREADTH_LABEL_MAP.get(label.strip())
        if key and key not in found:
            structured[key] = int(value.replace(',', ''))
            found.add(key)

    # 2) meta description："2026-12-28，A股赚钱效应分布，其中54家涨停，60家跌停，1907家上涨，3140家下跌，…"
    page_date = None
    desc_match = re.search(r'<meta\s+name="description"\s+content="([^"]*)"', html)
    if desc_match:
        desc = desc_match.group(1)
        date_match = re.match(r'\s*(\d{4}-\d{2}-\d{2})', desc)
        if date_match:
            page_date = date_match.group(1)
        for label, key in BREADTH_LABEL_MAP.items():
            if key in found:
                continue
            # 只匹配"N家上涨，"这种整段计数，排除"N家上涨0%~3%"这类区间桶
            m = re.search(rf'(\d+)家{label}[，。,]', desc)
            if m:
                structured[key] = int(m.group(1))
                found.add(key)

    return page_date, structured


def fetch_market_breadth() -> tuple[str | None, dict]:
    """抓取乐咕乐股页面并解析涨跌家数"""
    resp = requests.get(
        LEGU_MARKET_ACTIVITY_URL,
        headers={
            'User-Agent': (
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
                '(KHTML, like Gecko) Chrome/120.0 Safari/537.36'
            ),
        },
        timeout=20,
    )
    resp.raise_for_status()
    resp.encoding = 'utf-8'
    return parse_legu_market_activity(resp.text)


def collect_market_breadth(sb: Client) -> None:
    """
    收盘后采集全市场涨跌家数，写入 marketBreadth 表。
    仅在北京时间 17:00-19:00 窗口内执行（A股 15:00 收盘后数据稳定）。
    幂等：当日已有记录则跳过。
    """
    now_bj = datetime.now(ZoneInfo('Asia/Shanghai'))
    if not is_trading_day(now_bj.strftime('%Y-%m-%d')):
        print(f'  [marketBreadth] 非交易日（周末/节假日），跳过')
        return
    if not (17 <= now_bj.hour < 19):
        print(f'  [marketBreadth] 当前 {now_bj.strftime("%H:%M")} BJ，不在 17:00-19:00 窗口，跳过')
        return

    trade_date = now_bj.strftime('%Y-%m-%d')

    try:
        # 幂等：已存在则跳过
        existing = sb.table('marketBreadth').select('id').eq('trade_date', trade_date).execute()
        if existing.data:
            print(f'  [marketBreadth] {trade_date} 已存在，跳过')
            return

        page_date, structured = fetch_market_breadth()
        if page_date and page_date != trade_date:
            print(f'  [marketBreadth] 页面数据日期 {page_date} 不是今天 {trade_date}，跳过')
            return

        if structured['rise'] + structured['fall'] == 0:
            raise ValueError('页面未解析到涨跌家数，可能页面结构又变了')

        record = {
            'id': str(uuid.uuid4()),
            'trade_date': trade_date,
            **structured,
            'created_at': now_utc_ms(),
        }
        sb.table('marketBreadth').insert(record).execute()
        print(
            f'  [marketBreadth] 写入成功 {trade_date}：'
            f'涨{structured["rise"]} 跌{structured["fall"]} 涨停{structured["limit_up"]}'
        )

    except Exception as e:
        print(f'  [marketBreadth] 采集失败: {e}')


# ===== 韭研涨停原因采集 =====

def collect_limit_up_reasons(sb: Client, manual_date: str | None = None) -> None:
    """
    收盘后采集韭研公社「涨停简图」题材聚类数据，写入 limitUpReasons 表。
    定时触发时仅在北京时间 17:00-20:00 窗口内执行（A股 15:00 收盘后数据稳定）；
    传入 manual_date 时跳过窗口检查，用于随时测试和补采。
    幂等：当日已有记录则跳过。

    数据源：韭研公社「涨停简图」PNG（每日收盘后生成）
    通过 Node.js 脚本 scripts/daily-review/jiuyan-image-fetch.ts 调通义千问 Vision 解析。
    """
    now_bj = datetime.now(ZoneInfo('Asia/Shanghai'))
    pick_date = manual_date or now_bj.strftime('%Y-%m-%d')
    if not is_trading_day(pick_date):
        print(f'  [limitUpReasons] {pick_date} 非交易日（周末/节假日），跳过')
        return
    if manual_date:
        print(f'  [limitUpReasons] 手动指定日期 {pick_date}，跳过时间窗口检查')
    elif not (17 <= now_bj.hour < 20):
        print(f'  [limitUpReasons] 当前 {now_bj.strftime("%H:%M")} BJ，不在 17:00-20:00 窗口，跳过')
        return

    try:
        # 幂等：已存在则跳过
        existing = sb.table('limitUpReasons').select('id').eq('pick_date', pick_date).execute()
        if existing.data:
            print(f'  [limitUpReasons] {pick_date} 已存在，跳过')
            return

        # 调用 Node.js 提取脚本（涨停简图 PNG + Claude Vision 解析）
        script_path = project_root / 'scripts' / 'daily-review' / 'jiuyan-image-fetch.ts'
        if not script_path.exists():
            print(f'  [limitUpReasons] 提取脚本不存在: {script_path}')
            return

        proc = subprocess.run(
            ['npx', '--yes', 'tsx', str(script_path), pick_date],
            cwd=str(project_root / 'scripts' / 'daily-review'),
            capture_output=True,
            text=True,
            # 涨停多的交易日千问生成可超 300s，脚本内单次给 540s，这里留出取图和 npx 启动余量
            timeout=600,
        )
        if proc.returncode != 0:
            # 输出完整 stderr：只截尾部会把 tsx 报错的首行（真正原因）截掉
            print(f'  [limitUpReasons] Node 脚本失败: {proc.stderr.strip()}')
            return

        data = json.loads(proc.stdout)
        themes = data.get('themes', [])
        if not themes:
            print(f'  [limitUpReasons] {pick_date} 无题材数据（可能非交易日），跳过')
            return

        record = {
            'id': str(uuid.uuid4()),
            'pick_date': pick_date,
            'themes': themes,
            'raw_image_url': data.get('raw_image_url'),
            'source': 'jiuyan-image',
            'created_at': now_utc_ms(),
        }
        sb.table('limitUpReasons').insert(record).execute()
        print(
            f'  [limitUpReasons] 写入成功 {pick_date}：'
            f'{data["theme_count"]} 个题材，{data["stock_count"]} 只股票'
        )

    except subprocess.TimeoutExpired:
        print('  [limitUpReasons] Node 脚本超时（600s）')
    except Exception as e:
        print(f'  [limitUpReasons] 采集失败: {e}')


# ===== 主流程 =====

def run(mode: str = 'full'):
    mode_label = {'full': '全部来源', 'flash': '仅快讯', 'depth': '热门+A股'}[mode]
    print(f'\n{"=" * 55}')
    print(f'财联社新闻采集（{mode_label}）- {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    print(f'{"=" * 55}\n')

    # Step 0: 环境变量检查
    check_env()

    need_sign = mode in ('full', 'depth')

    # Step 1: 生成并验证 sign（快讯模式不需要）
    if need_sign:
        print('[1/5] 生成 sign...')
        sign = fetch_sign()
        if not validate_sign(sign):
            send_alert(f'sign 验证失败，请检查财联社接口是否变更，sign={sign}')
            sys.exit(1)
        print(f'      sign 验证通过\n')
    else:
        print('[1/5] 快讯模式，跳过 sign\n')

    # Step 2: 连接 Supabase
    print('[2/5] 连接 Supabase...')
    sb = connect_supabase_with_retry()
    print('      连接成功\n')

    # Step 3: 按模式采集
    print('[3/5] 采集新闻...')
    hot_items = []
    top_ashare, depth_ashare = [], []
    top_top, depth_top       = [], []
    top_global, depth_global = [], []
    top_tech, depth_tech     = [], []
    flash_items = []
    if mode in ('full', 'depth'):
        hot_items                = collect_hot()
        top_ashare, depth_ashare = collect_depth_ashare()
        top_top, depth_top       = collect_depth_top()
        top_global, depth_global = collect_depth_global()
        top_tech, depth_tech     = collect_depth_tech()
    if mode in ('full', 'flash'):
        flash_items = collect_flash()
    total_collected = (len(hot_items)
                       + len(top_ashare) + len(depth_ashare)
                       + len(top_top)    + len(depth_top)
                       + len(top_global) + len(depth_global)
                       + len(top_tech)   + len(depth_tech)
                       + len(flash_items))
    print(
        f'\n      合计采集：热门 {len(hot_items)} + '
        f'A股深度头条 {len(top_ashare)} + A股深度文章 {len(depth_ashare)} + '
        f'头条深度头条 {len(top_top)} + 头条深度文章 {len(depth_top)} + '
        f'环球深度头条 {len(top_global)} + 环球深度文章 {len(depth_global)} + '
        f'科创深度头条 {len(top_tech)} + 科创深度文章 {len(depth_tech)} + '
        f'快讯 {len(flash_items)} = {total_collected} 条\n'
    )

    # Step 4: 写入数据库（优先级：热门 > A股 > 头条 > 环球 > 科创 > 快讯）
    print('[4/5] 写入数据库...')
    total_inserted, total_skipped = 0, 0
    for name, items in [
        ('热门',        hot_items),
        ('A股深度-头条', top_ashare),
        ('A股深度-文章', depth_ashare),
        ('头条深度-头条', top_top),
        ('头条深度-文章', depth_top),
        ('环球深度-头条', top_global),
        ('环球深度-文章', depth_global),
        ('科创深度-头条', top_tech),
        ('科创深度-文章', depth_tech),
        ('快讯',        flash_items),
    ]:
        if not items:
            continue
        ins, skip = upsert_news(sb, items)
        total_inserted += ins
        total_skipped  += skip
        print(f'      {name}：写入 {ins} 条，跳过重复 {skip} 条')

    # Step 5: 清理旧数据
    print('\n[5/5] 清理旧数据...')
    cleanup_old_news(sb)

    # Step 6: 收盘后涨跌家数采集（仅 flash/full 模式，17:00-20:00 BJ 窗口）
    if mode in ('full', 'flash'):
        print('\n[6/7] 采集涨跌家数（收盘窗口检查）...')
        collect_market_breadth(sb)

    # Step 7: 韭研涨停原因采集（仅 flash/full 模式，17:00-20:00 BJ 窗口）
    if mode in ('full', 'flash'):
        print('\n[7/7] 采集韭研涨停原因（收盘窗口检查）...')
        collect_limit_up_reasons(sb)

    print(f'\n{"=" * 55}')
    print(f'采集完成！新增 {total_inserted} 条，跳过重复 {total_skipped} 条')
    print(f'{"=" * 55}\n')


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument(
        '--mode',
        choices=['full', 'flash', 'depth'],
        default='full',
        help='full=全部来源, flash=仅快讯, depth=热门+A股'
    )
    parser.add_argument(
        '--limitup-date',
        help='只跑第 7 步（韭研涨停简图）并指定日期 YYYY-MM-DD，跳过时间窗口，用于测试/补采'
    )
    args = parser.parse_args()
    if args.limitup_date:
        import re
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', args.limitup_date):
            print(f'❌ --limitup-date 格式必须为 YYYY-MM-DD：{args.limitup_date}')
            sys.exit(1)
        check_env()
        print(f'[7/7] 采集韭研涨停原因（手动 {args.limitup_date}）...')
        collect_limit_up_reasons(connect_supabase_with_retry(), manual_date=args.limitup_date)
    else:
        run(mode=args.mode)
