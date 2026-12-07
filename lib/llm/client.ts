import { jsonrepair } from 'jsonrepair';
import { repairJsonLatexEscapes } from '../agent/latex-sanitize';

interface MessageContentText {
  type: 'text';
  text: string;
}

interface MessageContentImage {
  type: 'image_url';
  image_url: {
    url: string;
  };
}

export type MessageContent = string | (MessageContentText | MessageContentImage)[];

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: MessageContent;
}

export interface CompletionOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
}

const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

export async function callQwenLLM(
  messages: ChatMessage[],
  options: CompletionOptions = {}
): Promise<string> {
  const apiKey = process.env.QWEN_API_KEY;
  if (!apiKey) {
    throw new Error('QWEN_API_KEY 未配置，无法调用 Qwen LLM');
  }
  const baseUrl = process.env.QWEN_BASE_URL || DEFAULT_BASE_URL;
  const model = options.model || process.env.QWEN_MODEL || 'qwen-turbo';

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? Number(process.env.QWEN_TIMEOUT_MS || 120000);
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const isOpenAiReasoningGateway = /^gpt-/i.test(model) || /token\.tpgofighting\.top/i.test(baseUrl);
  const normalizedMessages = isOpenAiReasoningGateway
    ? messages.map((message) => (message.role === 'system' ? { ...message, role: 'developer' } : message))
    : messages;

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: normalizedMessages,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 3200,
        ...(options.jsonMode ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`Qwen API Error (${res.status}): ${errorText}`);
    }

    const data = await res.json();
    const content = data.choices?.[0]?.message?.content || '';
    return content;
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      throw new Error(`Qwen LLM API 请求超时 (${Math.round(timeoutMs / 1000)}s)`);
    }
    throw err;
  }
}

/**
 * 结构化 JSON 提取工具函数（自动过滤 markdown 标记并使用 jsonrepair 自动容错修复）
 */
export function extractJsonFromMarkdown<T = any>(text: string): T {
  let cleaned = text.trim();

  // Plain JSON can contain Markdown code fences inside question strings.
  try {
    return JSON.parse(repairJsonLatexEscapes(cleaned));
  } catch {}

  // Prefer an outer fence that spans the entire response.
  const jsonMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*)\s*```$/i) ?? cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (jsonMatch && jsonMatch[1]) {
    cleaned = jsonMatch[1].trim();
  }

  function parseCandidate(candidate: string): T {
    const repaired = repairJsonLatexEscapes(candidate);
    for (const input of new Set([repaired, candidate])) {
      try {
        return JSON.parse(input);
      } catch {}
    }
    for (const input of new Set([repaired, candidate])) {
      try {
        return JSON.parse(jsonrepair(input));
      } catch {}
    }
    throw new SyntaxError('无效的模型 JSON');
  }

  try {
    return parseCandidate(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1) {
      const sub = lastBrace > firstBrace ? cleaned.substring(firstBrace, lastBrace + 1) : cleaned.substring(firstBrace);
      return parseCandidate(sub);
    }
    throw new Error('无法修复并解析模型返回的 JSON\n原始输出: ' + text.slice(0, 300));
  }
}
