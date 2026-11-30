/**
 * 通义千问 OpenAI 兼容接口的流式（SSE）响应解析
 *
 * 为什么用流式：非流式请求要等模型全部生成完才返回响应头，涨停多的交易日生成超过 300s，
 * 会撞上 Node 内置 fetch（undici）默认 300s 的 headersTimeout，报 "fetch failed"
 * （2026-11-30 涨停 230 只，17/18/19 点三轮全灭）。流式请求响应头立即返回，之后持续有数据块，
 * 只要相邻两块间隔不超过 300s（bodyTimeout）就不会被断开。
 */

export interface QwenStreamResult {
  content: string;
  finishReason?: string;
}

interface QwenStreamChunk {
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
  error?: { message?: string; code?: string };
}

/** 把完整的 SSE 文本拼回模型输出正文，并取出 finish_reason；流里带 error 时抛错 */
export function parseQwenSse(raw: string): QwenStreamResult {
  let content = '';
  let finishReason: string | undefined;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;

    let chunk: QwenStreamChunk;
    try {
      chunk = JSON.parse(payload) as QwenStreamChunk;
    } catch {
      throw new Error(`Qwen 流式数据块不是合法 JSON：${payload.slice(0, 200)}`);
    }
    if (chunk.error) {
      throw new Error(`Qwen 流式返回错误：${chunk.error.code ?? ''} ${chunk.error.message ?? ''}`);
    }
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    if (choice.delta?.content) content += choice.delta.content;
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }

  return { content, finishReason };
}
