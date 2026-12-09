import { setTimeout as delay } from 'node:timers/promises';
import { extractJsonFromMarkdown } from '../llm/client';
import type { PaperPassage, Question, SamplePaper } from '../types/paper';

export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp';
export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: ImageMediaType; data: string } };
export type ApiMessage = { role: 'user' | 'assistant'; content: string | ContentBlock[] };
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export const IMAGE_MEDIA_TYPES: Readonly<Record<string, ImageMediaType | undefined>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const RETRY_DELAYS = [500, 1500];
const DEFAULT_API_TIMEOUT_MS = 28_000;
const MAX_API_TIMEOUT_MS = 2_147_483_647;
export const RAISED_MAX_TOKENS = 16_384;

export function isAntigravityApiEngineEnabled(): boolean {
  return process.env.TPAPER_ENGINE === 'antigravity-api';
}

export function requireApiKey(): string {
  const apiKey = process.env.ANTIGRAVITY_API_KEY?.trim();
  if (!apiKey) throw new Error('ANTIGRAVITY_API_KEY 未配置，无法调用 Antigravity API');
  return apiKey;
}

export function readInteger(value: string | undefined, fallback: number): number {
  const number = Number(value?.trim() || fallback);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

export type SlotPool = { active: number; waiting: Array<() => void> };

const processState = globalThis as typeof globalThis & {
  tpaperAntigravityState?: { pdf: SlotPool; messages: SlotPool; activeEnrichments: Set<string> };
};
export const antigravitySharedState = processState.tpaperAntigravityState ??= {
  pdf: { active: 0, waiting: [] },
  messages: { active: 0, waiting: [] },
  activeEnrichments: new Set(),
};

function acquireGlobalSlot(pool: SlotPool, limit: number): Promise<() => void> {
  return new Promise((resolve) => {
    const admit = () => {
      pool.active++;
      resolve(() => {
        pool.active--;
        pool.waiting.shift()?.();
      });
    };
    if (pool.active >= limit || pool.waiting.length) pool.waiting.push(admit);
    else admit();
  });
}

export function acquirePdfSlot(): Promise<() => void> {
  return acquireGlobalSlot(antigravitySharedState.pdf, 1);
}

export function configuredApiTimeout(): number {
  const timeout = readInteger(process.env.ANTIGRAVITY_API_TIMEOUT_MS, DEFAULT_API_TIMEOUT_MS);
  return timeout > 0 && timeout <= MAX_API_TIMEOUT_MS ? timeout : DEFAULT_API_TIMEOUT_MS;
}

function isNetworkTimeout(error: unknown): boolean {
  const failure = error as { name?: string; code?: string; cause?: { code?: string } } | null;
  const code = failure?.cause?.code ?? failure?.code;
  return failure?.name === 'TimeoutError' || failure?.name === 'AbortError'
    || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT'
    || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT';
}

export function isUpstreamUnavailableError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /HTTP (?:500|502|503|504|429)|超时|ECONNREFUSED|fetch failed|超出输出长度限制|未返回有效的试卷 JSON|SSE 响应体为空|缺少 questions 数组|MaxTokensMessagesError/i.test(msg);
}

class RetryableMessagesError extends Error {}

export class MaxTokensMessagesError extends Error {
  constructor() {
    super('Antigravity API 返回的试卷 JSON 超出输出长度限制');
    this.name = 'MaxTokensMessagesError';
  }
}

class MessagesHttpError extends Error {
  constructor(readonly status: number, readonly retryAfterMs = 0) {
    super('Antigravity API 请求失败（HTTP ' + status + '）');
  }
}

async function readOpenAiSseResponse(response: Response): Promise<{ text: string; finishReason?: string }> {
  if (!response.body) throw new RetryableMessagesError('Antigravity API SSE 响应体为空');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let finishReason: string | undefined;

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    try {
      const chunk = JSON.parse(payload) as {
        choices?: Array<{
          finish_reason?: string | null;
          delta?: { content?: string | Array<{ type?: string; text?: string }> };
        }>;
      };
      const choice = chunk?.choices?.[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      const deltaContent = choice?.delta?.content;
      if (typeof deltaContent === 'string') text += deltaContent;
      else if (Array.isArray(deltaContent)) {
        for (const part of deltaContent) {
          if (part?.type === 'text' && typeof part.text === 'string') text += part.text;
        }
      }
    } catch {}
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
        processLine(buffer.slice(0, newlineIndex));
        buffer = buffer.slice(newlineIndex + 1);
      }
    }
    buffer += decoder.decode();
    if (buffer) processLine(buffer);
  } finally {
    reader.releaseLock();
  }
  return { text, finishReason };
}

function configuredRetryDelays(): { delays: number[]; jitter: boolean } {
  const raw = process.env.ANTIGRAVITY_API_RETRY_DELAYS?.trim();
  if (!raw) return { delays: RETRY_DELAYS, jitter: false };
  const parsed = raw.split(',').map((part) => Number(part.trim())).filter((n) => Number.isFinite(n) && n >= 0);
  return parsed.length ? { delays: parsed, jitter: true } : { delays: RETRY_DELAYS, jitter: false };
}

function parseRetryAfterMs(headerValue: string | null): number {
  if (!headerValue) return 0;
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(15_000, Math.round(seconds * 1000));
  }
  return 0;
}

export function useOpenAiProtocol(baseURL: string, model: string): boolean {
  const protocol = process.env.ANTIGRAVITY_API_PROTOCOL?.trim().toLowerCase();
  if (protocol === 'openai' || protocol === 'chat-completions') return true;
  if (protocol === 'anthropic' || protocol === 'messages') return false;
  return /^(?:gpt-|deepseek-)/i.test(model)
    || /^https?:\/\/(?:token\.tpgofighting\.top|api\.deepseek\.com)\/v1\/?$/i.test(baseURL);
}

export function toOpenAiMessages(
  system: string,
  messages: ApiMessage[],
  systemRole: 'developer' | 'system' = 'developer',
) {
  return [
    ...(system ? [{ role: systemRole, content: system }] : []),
    ...messages.map((message) => {
      if (typeof message.content === 'string') {
        return { role: message.role, content: message.content };
      }
      return {
        role: message.role,
        content: message.content.map((block) =>
          block.type === 'text'
            ? { type: 'text' as const, text: block.text }
            : {
                type: 'image_url' as const,
                image_url: { url: `data:${block.source.media_type};base64,${block.source.data}` },
              }),
      };
    }),
  ];
}

export async function runWorkerPool<T>(
  total: number,
  concurrency: number,
  runItem: (index: number) => Promise<T>,
  onDone?: (completed: number, total: number) => void,
): Promise<T[]> {
  const results = new Array<T>(total);
  if (!total) return results;
  let next = 0;
  let completed = 0;
  let failed = false;
  async function worker() {
    try {
      while (!failed && next < total) {
        const index = next++;
        results[index] = await runItem(index);
        if (!failed) {
          completed++;
          onDone?.(completed, total);
        }
      }
    } catch (error) {
      failed = true;
      throw error;
    }
  }
  const settled = await Promise.allSettled(Array.from({ length: Math.min(concurrency, total) }, worker));
  for (const outcome of settled) {
    if (outcome.status === 'rejected') throw outcome.reason;
  }
  return results;
}

export async function callAntigravityMessages({
  system,
  messages,
  maxTokens,
  timeoutMs,
  reasoningEffort,
  model = process.env.ANTIGRAVITY_API_MODEL || 'gemini-3.8-flash',
  fallbackModel = process.env.ANTIGRAVITY_API_ENRICH_FALLBACK_MODEL || process.env.ANTIGRAVITY_API_MODEL || 'gemini-3.8-flash',
}: {
  system: string;
  messages: ApiMessage[];
  maxTokens?: number;
  timeoutMs?: number;
  reasoningEffort?: ReasoningEffort;
  model?: string;
  fallbackModel?: string;
}): Promise<unknown> {
  const apiKey = requireApiKey();
  const baseURL = process.env.ANTIGRAVITY_API_BASE_URL || 'https://token.tpgofighting.top/antigravity/v1';
  const baseTimeout = timeoutMs ?? configuredApiTimeout();
  let currentMaxTokens = maxTokens ?? 8192;
  let activeModel = model;
  const openAi = useOpenAiProtocol(baseURL, activeModel);
  const endpoint = `${baseURL.replace(/\/+$/, '')}${openAi ? '/chat/completions' : '/messages'}`;
  const headers: Record<string, string> = openAi
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` }
    : { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
  const serializeBody = (targetModel: string, limit: number) => JSON.stringify(
    openAi
      ? {
          model: targetModel,
          max_tokens: limit,
          temperature: 0.1,
          stream: true,
          response_format: { type: 'json_object' },
          ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
          messages: toOpenAiMessages(system, messages),
        }
      : { model: targetModel, max_tokens: limit, temperature: 0.1, system, messages },
  );
  let body = serializeBody(activeModel, currentMaxTokens);
  let attempt = 0;
  for (;;) {
    const timeout = Math.min(MAX_API_TIMEOUT_MS, Math.round(baseTimeout * (1 + attempt / 2)));
    const release = await acquireGlobalSlot(
      antigravitySharedState.messages, Math.max(1, readInteger(process.env.ANTIGRAVITY_API_GLOBAL_CONCURRENCY, 6)),
    );
    let signal: AbortSignal | undefined;
    try {
      try {
        signal = AbortSignal.timeout(timeout);
        const response = await fetch(endpoint, {
          method: 'POST',
          headers,
          body,
          signal,
          redirect: 'error',
        });
        if (!response.ok) {
          const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null);
          await response.body?.cancel().catch(() => {});
          throw new MessagesHttpError(response.status, retryAfterMs);
        }

        let text = '';
        if (openAi) {
          const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
          if (contentType.includes('text/event-stream')) {
            const sse = await readOpenAiSseResponse(response);
            if (sse.finishReason === 'length') {
              if (currentMaxTokens >= RAISED_MAX_TOKENS) throw new MaxTokensMessagesError();
              currentMaxTokens = RAISED_MAX_TOKENS;
              body = serializeBody(activeModel, currentMaxTokens);
              continue;
            }
            text = sse.text;
          } else {
            const data: {
              choices?: Array<{
                finish_reason?: string;
                message?: { content?: string | Array<{ type?: string; text?: string }> };
              }>;
            } | null = await response.json();
            const choice = data?.choices?.[0];
            if (choice?.finish_reason === 'length') {
              if (currentMaxTokens >= RAISED_MAX_TOKENS) throw new MaxTokensMessagesError();
              currentMaxTokens = RAISED_MAX_TOKENS;
              body = serializeBody(activeModel, currentMaxTokens);
              continue;
            }
            const content = choice?.message?.content;
            text = typeof content === 'string'
              ? content
              : Array.isArray(content)
                ? content.map((part) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : '')).join('')
                : '';
          }
        } else {
          const data: { stop_reason?: string; content?: Array<{ type?: string; text?: string }> } | null = await response.json();
          if (data?.stop_reason === 'max_tokens') {
            if (currentMaxTokens >= RAISED_MAX_TOKENS) throw new MaxTokensMessagesError();
            currentMaxTokens = RAISED_MAX_TOKENS;
            body = serializeBody(activeModel, currentMaxTokens);
            continue;
          }
          text = Array.isArray(data?.content)
            ? data.content.map((block) => block?.type === 'text' && typeof block.text === 'string' ? block.text : '').join('')
            : '';
        }
        try {
          const parsed = extractJsonFromMarkdown<unknown>(text);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        } catch {}
        throw new RetryableMessagesError('Antigravity API 未返回有效的试卷 JSON 对象');
      } finally {
        release();
      }
    } catch (error) {
      if (error instanceof MaxTokensMessagesError) throw error;
      const { delays: retryDelays, jitter } = configuredRetryDelays();
      const timedOut = signal?.aborted || isNetworkTimeout(error);
      const status = error instanceof MessagesHttpError ? error.status : 0;
      const serverError = status >= 500 && status <= 599;
      const exhausted = attempt >= retryDelays.length;
      if (activeModel === model && fallbackModel !== model
        && (status === 404 || status === 429 || (exhausted && (timedOut || serverError)))) {
        activeModel = fallbackModel;
        body = serializeBody(activeModel, currentMaxTokens);
        continue;
      }
      const retryable = timedOut || status === 429 || serverError
        || error instanceof RetryableMessagesError || error instanceof SyntaxError;
      if (!retryable) throw error;
      if (exhausted || activeModel !== model) {
        if (timedOut) throw new Error(`Antigravity API 请求超时（${timeout}ms）`);
        if (error instanceof SyntaxError) throw new Error('Antigravity API 响应不是有效的 JSON');
        throw error;
      }
      const baseDelay = retryDelays[attempt++] ?? RETRY_DELAYS[0];
      const retryAfter = error instanceof MessagesHttpError ? error.retryAfterMs : 0;
      const jitterMs = jitter ? Math.floor(Math.random() * 300) : 0;
      await delay(Math.max(baseDelay, retryAfter) + jitterMs);
    }
  }
}

export function imageBlock(bytes: Buffer, mediaType: ImageMediaType): ContentBlock {
  return { type: 'image', source: { type: 'base64', media_type: mediaType, data: bytes.toString('base64') } };
}

export function chunkTextByLimit(text: string, maxChars: number): string[] {
  if (!text) return [];
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  let chunk = '';
  for (let line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (chunk.length + line.length > maxChars && chunk) {
      chunks.push(chunk);
      chunk = '';
    }
    while (line.length > maxChars) {
      const end = /[\uD800-\uDBFF]/.test(line[maxChars - 1]) ? maxChars - 1 : maxChars;
      chunks.push(line.slice(0, end));
      line = line.slice(end);
    }
    chunk += line;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

export async function extractPdfText(bytes: Buffer) {
  const { PDFParse } = await import(/* webpackIgnore: true */ 'pdf-parse');
  const parser = new PDFParse({ data: bytes });
  try {
    return await parser.getText();
  } finally {
    await parser.destroy();
  }
}

export function needsChineseTranslation(text: string): boolean {
  const letters = text.match(/[A-Za-z]/g)?.length ?? 0;
  return letters >= 12 && !/[\u4e00-\u9fff]/.test(text);
}

export function isRealAnswer(answer: unknown, question: Question): answer is Question['correctAnswer'] {
  const parts = Array.isArray(answer) ? answer : [answer];
  if (!parts.length || !parts.every((part) => typeof part === 'string' && part.trim()
    && !/^(?:略|见解析|无|暂无范文|暂无参考答案)[。.!！]*$/.test(part.trim()))) return false;
  if (question.type === 'single-choice' || question.type === 'multiple-choice') {
    if (question.type === 'single-choice' && parts.length !== 1) return false;
    return parts.every((part) => question.options?.some(({ key }) => key === part));
  }
  return true;
}

export function answerContext(batch: Question[], sourcePassages: SamplePaper['passages']) {
  const questions = batch.map(({ id, type, question, formula, options, correctAnswer, passageId, answerFromSource }) => ({
    id, type, question, formula, options, correctAnswer, passageId, answerFromSource,
  }));
  const passageIds = new Set(batch.map(({ passageId }) => passageId));
  const passages = Object.fromEntries(Object.entries(sourcePassages ?? {}).filter(([id]) => passageIds.has(id)));
  return { questions, passages };
}
