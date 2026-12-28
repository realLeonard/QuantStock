"""
涨跌家数解析单元测试（不访问网络、不连数据库）
运行：cd scripts/zaobao/python && python -m unittest test_market_breadth -v
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cls_news_collector as col  # noqa: E402

DESC = (
    '2026-12-28，A股赚钱效应分布，其中54家涨停，60家跌停，1907家上涨，3140家下跌，'
    '1609家上涨0%~3%，155家上涨3%~5%，2649家下跌0%~3%，298家下跌3%~5%。'
)


def card(label: str, value: str) -> str:
    return (
        f'<div class="ma-metric-card"><span class="ma-metric-label">{label}</span>'
        f'<strong class="ma-metric-value is-up">{value}</strong></div>'
    )


CARDS = ''.join([
    card('上涨', '1907'), card('下跌', '3140'), card('平盘', '168'), card('停牌', '10'),
    card('涨停', '54'), card('跌停', '60'), card('真实涨停', '48'), card('ST涨停', '9'),
])


class ParseLeguMarketActivityTest(unittest.TestCase):
    def test_parse_cards_and_date(self) -> None:
        """改版后的页面：从指标卡片取数，从 description 取日期，"真实涨停"等不覆盖"涨停\""""
        html = f'<head><meta name="description" content="{DESC}"></head><body>{CARDS}</body>'
        page_date, data = col.parse_legu_market_activity(html)
        self.assertEqual(page_date, '2026-12-28')
        self.assertEqual(
            data,
            {'rise': 1907, 'fall': 3140, 'flat': 168, 'limit_up': 54, 'limit_down': 60},
        )

    def test_fallback_to_description(self) -> None:
        """没有指标卡片时从 description 补齐，且不会误取区间桶（1609家上涨0%~3%）"""
        html = f'<meta name="description" content="{DESC}">'
        page_date, data = col.parse_legu_market_activity(html)
        self.assertEqual(page_date, '2026-12-28')
        self.assertEqual(
            data,
            {'rise': 1907, 'fall': 3140, 'flat': 0, 'limit_up': 54, 'limit_down': 60},
        )

    def test_unrecognized_page(self) -> None:
        """页面结构完全对不上时返回全 0、无日期，由调用方报错"""
        page_date, data = col.parse_legu_market_activity('<html><body>维护中</body></html>')
        self.assertIsNone(page_date)
        self.assertEqual(data['rise'] + data['fall'], 0)

    def test_numbers_with_comma(self) -> None:
        """卡片数字带千分位逗号也能解析"""
        page_date, data = col.parse_legu_market_activity(card('上涨', '1,907'))
        self.assertIsNone(page_date)
        self.assertEqual(data['rise'], 1907)


if __name__ == '__main__':
    unittest.main()
