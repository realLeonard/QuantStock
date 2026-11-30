/**
 * qwen-sse 单元测试
 * 运行：npx tsx --test scripts/daily-review/qwen-sse.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQwenSse } from './qwen-sse';

const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;

test('按顺序拼接各数据块的 delta.content，并取出 finish_reason', () => {
  const raw =
    sse({ choices: [{ delta: { role: 'assistant', content: '' }, finish_reason: null }] }) +
    sse({ choices: [{ delta: { content: '{"themes":' }, finish_reason: null }] }) +
    sse({ choices: [{ delta: { content: '[]}' }, finish_reason: null }] }) +
    sse({ choices: [{ delta: { content: '' }, finish_reason: 'stop' }] }) +
    'data: [DONE]\n\n';
  assert.deepEqual(parseQwenSse(raw), { content: '{"themes":[]}', finishReason: 'stop' });
});

test('兼容 CRLF 换行、data: 后无空格，忽略注释行和空 choices（usage 块）', () => {
  const raw =
    ': keep-alive\r\n\r\n' +
    'data:{"choices":[{"delta":{"content":"ab"}}]}\r\n\r\n' +
    'data: {"choices":[],"usage":{"total_tokens":10}}\r\n\r\n' +
    'data: {"choices":[{"delta":{"content":"c"},"finish_reason":"length"}]}\r\n\r\n';
  assert.deepEqual(parseQwenSse(raw), { content: 'abc', finishReason: 'length' });
});

test('流中带 error 时抛出中文错误', () => {
  const raw = sse({ error: { code: 'Throttling', message: 'rate limit' } });
  assert.throws(() => parseQwenSse(raw), /Qwen 流式返回错误：Throttling rate limit/);
});

test('数据块不是合法 JSON 时抛错', () => {
  assert.throws(() => parseQwenSse('data: {oops\n\n'), /不是合法 JSON/);
});

test('空响应返回空正文', () => {
  assert.deepEqual(parseQwenSse(''), { content: '', finishReason: undefined });
});
