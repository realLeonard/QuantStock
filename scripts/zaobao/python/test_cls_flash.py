"""
快讯采集单元测试（不访问网络、不连数据库）
运行：cd scripts/zaobao/python && python -m unittest test_cls_flash -v
"""

import sys
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cls_news_collector as col  # noqa: E402


def make_art(art_id: int, ctime: int, level: str = 'B', title: str = '') -> dict:
    """构造一条接口返回的快讯"""
    return {
        'id': art_id,
        'ctime': ctime,
        'level': level,
        'title': title or f'快讯标题{art_id}',
        'content': f'【快讯标题{art_id}】财联社12月1日电，正文{art_id}',
        'subjects': [],
        'shareurl': f'https://www.cls.cn/detail/{art_id}',
    }


def make_resp(payload: dict) -> mock.Mock:
    resp = mock.Mock()
    resp.json.return_value = payload
    return resp


class FetchFlashRollTest(unittest.TestCase):
    def test_paginates_until_window_covered(self) -> None:
        """翻页直到最旧一条早于窗口下限，且每页都带 sign 和 refresh_type=1"""
        now = int(time.time())
        cutoff = (now - 3600) * 1000
        page1 = [make_art(i, now - i * 60) for i in range(1, 31)]        # 1~30 分钟前
        page2 = [make_art(i, now - i * 60) for i in range(31, 61)]       # 31~60 分钟前
        page3 = [make_art(i, now - i * 60) for i in range(61, 91)]       # 61~90 分钟前
        responses = [
            make_resp({'errno': 0, 'data': {'roll_data': p}}) for p in (page1, page2, page3)
        ]
        with mock.patch.object(col.requests, 'get', side_effect=responses) as get:
            roll = col._fetch_flash_roll(cutoff)
        self.assertEqual(get.call_count, 3)
        self.assertEqual(len(roll), 90)
        second_params = get.call_args_list[1].kwargs['params']
        self.assertEqual(second_params['last_time'], str(now - 30 * 60))
        self.assertEqual(second_params['refresh_type'], '1')
        unsigned = {k: v for k, v in second_params.items() if k != 'sign'}
        self.assertEqual(second_params['sign'], col.generate_sign(unsigned))

    def test_stops_when_page_has_no_new_items(self) -> None:
        """接口忽略 last_time 返回同一页时不死循环"""
        now = int(time.time())
        page = [make_art(i, now - i * 10) for i in range(1, 6)]
        resp = make_resp({'errno': 0, 'data': {'roll_data': page}})
        with mock.patch.object(col.requests, 'get', return_value=resp) as get:
            roll = col._fetch_flash_roll((now - 4 * 3600) * 1000)
        self.assertEqual(get.call_count, 2)
        self.assertEqual(len(roll), 5)

    def test_raises_on_errno(self) -> None:
        resp = make_resp({'errno': '10012', 'msg': '签名错误'})
        with mock.patch.object(col.requests, 'get', return_value=resp):
            with self.assertRaises(RuntimeError):
                col._fetch_flash_roll(0)


class CollectFlashTest(unittest.TestCase):
    def test_filters_level_and_window(self) -> None:
        """只保留窗口内的 A/B 级快讯"""
        now = int(time.time())
        roll = [
            make_art(1, now - 60, 'B'),
            make_art(2, now - 120, 'C'),
            make_art(3, now - 5 * 3600, 'A'),  # 超出 4h 窗口
            make_art(4, now - 180, 'A'),
        ]
        with mock.patch.object(col, '_fetch_flash_roll', return_value=roll):
            items = col.collect_flash()
        self.assertEqual([it['cls_id'] for it in items], ['1', '4'])
        self.assertEqual(items[0]['published_at'], (now - 60) * 1000)
        self.assertIn('快讯', items[0]['categories'])

    def test_falls_back_to_cache_when_roll_fails(self) -> None:
        """滚动接口异常时回退 /api/cache，且日志不含「采集失败」以免被巡检误报"""
        now = int(time.time())
        with mock.patch.object(col, '_fetch_flash_roll', side_effect=RuntimeError('errno=1')), \
                mock.patch.object(col, '_fetch_flash_cache',
                                  return_value=[make_art(9, now - 30, 'B')]), \
                mock.patch('builtins.print') as fake_print:
            items = col.collect_flash()
        self.assertEqual([it['cls_id'] for it in items], ['9'])
        logs = ' '.join(str(c.args[0]) for c in fake_print.call_args_list)
        self.assertIn('回退', logs)
        self.assertNotIn('采集失败', logs)


if __name__ == '__main__':
    unittest.main()
