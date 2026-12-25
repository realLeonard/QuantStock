import { Hono } from 'hono';
import { adminAuth } from '../middleware/auth';
import { db } from '../db';
import { summarizeDays, buildReconcile } from '../utils/theme-radar-summary';
import type { ThemeRadarDetail } from '@quantstock/types';

type Variables = {
  authUid: string;
  authPhone: string;
  adminUser: Record<string, unknown>;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const themeRadar = new Hono<{ Variables: Variables }>();

// GET /api/theme-radar/days - 近 N 个交易日的榜单概况（日期降序）
themeRadar.get('/theme-radar/days', adminAuth, async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 60, 1), 250);
  try {
    const rows = await db.listThemeRadarCategories(limit);
    return c.json({ data: summarizeDays(rows).slice(0, limit) });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 500);
  }
});

// GET /api/theme-radar/:date - 指定交易日的题材雷达（榜单 + 追涨环境 + 对账）
themeRadar.get('/theme-radar/:date', adminAuth, async (c) => {
  const { date } = c.req.param();
  if (!DATE_RE.test(date)) {
    return c.json({ error: '日期格式不正确' }, 400);
  }
  try {
    const [themes, env, resolved, returns] = await Promise.all([
      db.getThemeRadarByDate(date),
      db.getThemeRadarEnv(date),
      db.listThemeRadarResolved(date),
      db.listThemeRadarReturns(date),
    ]);
    const detail: ThemeRadarDetail = {
      trade_date: date,
      env,
      themes,
      reconcile: buildReconcile(resolved),
      returns,
    };
    return c.json({ data: detail });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 500);
  }
});

export default themeRadar;
