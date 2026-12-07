import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { SamplePaper } from '../types/paper';
import {
  extractAntigravityDocxText,
  finalizeAntigravityPaper,
  loadAntigravityManifest,
  mergeAntigravityBatchManifests,
  mergeAntigravityBatchObjects,
  normalizeAntigravityAnswer,
  normalizeAntigravityPaper,
  renderAntigravityPdfPages as renderAntigravityPdfPagesImpl,
  reviewAntigravityPaper,
  spawnAsync,
  type AgyProgressUpdate,
  type AntigravityRunResult,
} from './paper-extract-utils';
import type { JobStatus } from './types';

export {
  extractAntigravityDocxText,
  finalizeAntigravityPaper,
  loadAntigravityManifest,
  mergeAntigravityBatchManifests,
  mergeAntigravityBatchObjects,
  normalizeAntigravityAnswer,
  normalizeAntigravityPaper,
  reviewAntigravityPaper,
  type AgyProgressUpdate,
  type AntigravityRunResult,
};

export function renderAntigravityPdfPages(
  ...args: Parameters<typeof renderAntigravityPdfPagesImpl>
): ReturnType<typeof renderAntigravityPdfPagesImpl> {
  return renderAntigravityPdfPagesImpl(...args);
}

export interface ParsedAgyEvent {
  kind: 'init' | 'step' | 'result' | 'ignored';
  status?: string;
  response?: string;
  error?: string;
  activity?: string;
  stage?: 'parsing' | 'understanding' | 'designing' | 'generating' | 'verifying';
}

const DEFAULT_MODEL = 'gemini-3.8-flash-low';
const DEFAULT_TIMEOUT_SECONDS = 480;
const BATCH_PAGE_COUNT = 8;

// Simple in-process FIFO concurrency limiter (default 1 for 2GB RAM server safety)
let activeWorkers = 0;
const waitQueue: Array<() => void> = [];

function acquireSlot(): Promise<() => void> {
  const maxConcurrency = Math.max(1, Number(process.env.AGY_MAX_CONCURRENCY || 1));
  if (activeWorkers < maxConcurrency) {
    activeWorkers += 1;
    return Promise.resolve(() => {
      activeWorkers = Math.max(0, activeWorkers - 1);
      const next = waitQueue.shift();
      if (next) next();
    });
  }
  return new Promise((resolve) => {
    waitQueue.push(() => {
      activeWorkers += 1;
      resolve(() => {
        activeWorkers = Math.max(0, activeWorkers - 1);
        const next = waitQueue.shift();
        if (next) next();
      });
    });
  });
}

export function isAntigravityEngineEnabled(): boolean {
  return process.env.TPAPER_ENGINE === 'antigravity';
}

export function parseAgyStreamEvent(line: string): ParsedAgyEvent {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return { kind: 'ignored' };

  let ev: any;
  try {
    ev = JSON.parse(trimmed);
  } catch {
    return { kind: 'ignored' };
  }

  if (ev.event === 'init') {
    return {
      kind: 'init',
      activity: `已连接 Antigravity (${ev.init?.model || DEFAULT_MODEL})`,
      stage: 'parsing',
    };
  }

  if (ev.event === 'result') {
    const r = ev.result || {};
    return {
      kind: 'result',
      status: r.status,
      response: typeof r.response === 'string' ? r.response : undefined,
      error: r.error ? String(r.error) : undefined,
    };
  }

  if (ev.event === 'step_update') {
    const su = ev.step_update || {};
    const stepType = String(su.step_type || '');
    // Ignore echoed user prompt and internal thinking deltas to prevent premature progress jumps
    if (stepType === 'user_input' || stepType === 'thinking') {
      return { kind: 'ignored' };
    }
    const rawText = JSON.stringify(su).toLowerCase();

    if (stepType === 'tool_call' || su.tool || su.command) {
      if (rawText.includes('audit-paper-html') || rawText.includes('playwright')) {
        return {
          kind: 'step',
          stage: 'verifying',
          activity: 'Gemini 4 Hydrogen 正在运行无头 Chromium 双视口质检与自修复…',
        };
      }
      if (rawText.includes('index.html')) {
        return {
          kind: 'step',
          stage: 'generating',
          activity: 'Gemini 4 Hydrogen 正在编写对齐 NJUPT 标准的单文件交互 HTML…',
        };
      }
      if (rawText.includes('manifest.json')) {
        return {
          kind: 'step',
          stage: 'designing',
          activity: 'Gemini 4 Hydrogen 正在整理题目结构与深度解析…',
        };
      }
      if (rawText.includes('view_file') || rawText.includes('pages/page-') || rawText.includes('input/')) {
        return {
          kind: 'step',
          stage: 'parsing',
          activity: 'Gemini 4 Hydrogen 正在多模态读取并识别原卷页面…',
        };
      }
    }

    if (stepType === 'agent_response' && typeof su.text_delta === 'string' && su.text_delta.trim()) {
      return {
        kind: 'step',
        stage: 'understanding',
        activity: 'Gemini 4 Hydrogen 正在深度推导考点、公式与交互逻辑…',
      };
    }
  }

  return { kind: 'ignored' };
}

function sanitizeFilename(name: string): string {
  const base = basename(name || 'paper.pdf').replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, '_');
  return base || 'paper.pdf';
}

interface PreparedWorkspace {
  jobDir: string;
  inputPath: string;
  outputDir: string;
  safeName: string;
  pageImages: string[];
  extractedTextPath?: string;
}

async function prepareJobWorkspace(jobId: string, fileName: string, rawContent?: string | Buffer | Uint8Array): Promise<PreparedWorkspace> {
  const projectRoot = process.cwd();
  const jobDir = join(projectRoot, 'data', 'jobs', jobId);
  const inputDir = join(jobDir, 'input');
  const pagesDir = join(jobDir, 'pages');
  const outputDir = join(jobDir, 'output');

  mkdirSync(inputDir, { recursive: true });
  mkdirSync(pagesDir, { recursive: true });
  mkdirSync(outputDir, { recursive: true });

  const safeName = sanitizeFilename(fileName);
  const inputPath = join(inputDir, safeName);
  if (typeof rawContent === 'string') {
    writeFileSync(inputPath, rawContent, 'utf8');
  } else if (rawContent && (Buffer.isBuffer(rawContent) || rawContent instanceof Uint8Array)) {
    writeFileSync(inputPath, Buffer.from(rawContent));
  } else {
    throw new Error('无法从文档中提取可用试卷内容');
  }

  const ext = extname(safeName).toLowerCase();
  let extractedTextPath: string | undefined;
  let pageImages: string[] = [];

  if (ext === '.pdf') {
    const outTxt = join(inputDir, 'extracted.txt');
    for (const name of readdirSync(pagesDir).filter((name) => /^page-\d{2}\.(?:png|jpg)$/.test(name))) {
      rmSync(join(pagesDir, name));
    }
    const [textResult, renderedPages] = await Promise.all([
      spawnAsync(
        process.execPath,
        [
          '-e',
          `const fs=require('fs'),{PDFParse}=require('pdf-parse');(async()=>{const p=new PDFParse({data:fs.readFileSync(process.argv[1])});const r=await p.getText();fs.writeFileSync(process.argv[2],r.text||'');await p.destroy();})().catch(()=>process.exit(1));`,
          inputPath,
          outTxt,
        ],
        { cwd: projectRoot, timeout: 15000 }
      ),
      renderAntigravityPdfPages(inputPath, pagesDir, jobDir).catch(() => []),
    ]);
    if (textResult.status === 0 && existsSync(outTxt)) {
      extractedTextPath = outTxt;
    }
    pageImages = renderedPages;
    if (extractedTextPath && pageImages.length > 8) {
      const meaningfulText = readFileSync(extractedTextPath, 'utf8')
        .replace(/^\s*--[ \t]+\d+[ \t]+of[ \t]+\d+[ \t]+--[ \t]*$/gm, '')
        .replace(/\s/g, '');
      if (meaningfulText.length >= 400) pageImages = pageImages.slice(0, 8);
    }
  } else if (ext === '.docx') {
    const outTxt = join(inputDir, 'extracted.txt');
    try {
      await extractAntigravityDocxText(inputPath, outTxt, jobDir);
      extractedTextPath = outTxt;
    } catch {
      // The CLI can still read the original document when text extraction fails.
    }
  }

  return { jobDir, inputPath, outputDir, safeName, pageImages, extractedTextPath };
}

function buildAntigravityPrompt(
  workspace: PreparedWorkspace,
  originalFileName: string,
  outManifest: string,
  batch?: { start: number; end: number },
): string {
  const { inputPath, pageImages, extractedTextPath } = workspace;
  const selectedPages = batch ? pageImages.slice(batch.start, batch.end) : pageImages;
  const sources = [
    !batch && `- 原始文件：${inputPath}`,
    !batch && extractedTextPath && `- 提取的全文：${extractedTextPath}`,
    ...selectedPages.map((path) => `- 页面 JPEG：${path}`),
  ].filter(Boolean);
  const readingInstructions = batch
    ? `用 view_file 并行读取以上 JPEG，按页序转录题干从第 ${batch.start + 1} 至 ${batch.end} 页开始的题目。若题目跨页，仅按需读取相邻页面补齐题干、选项、小问和材料，勿单独收录在本组之前开始的题目。优先记录原卷元数据，缺失字段可省略；只有明确标注全卷总分时才填写 totalPoints。本组没有新题时写入空 questions 数组。`
    : '用 view_file 并行读取提供的页面 JPEG 和全文，按原卷页序核对全部内容。结合图像与文字核对公式、图示、表格及双语排版。若提供的资料未覆盖全卷（PDF 最多预渲染 32 页，长电子版试卷提供前 8 页图像及全文），从原文件读取缺失内容。';

  return `将试卷「${originalFileName}」准确转录为结构化 JSON，唯一产出文件为 ${outManifest}。

【原卷资料】
${sources.join('\n')}

${readingInstructions}

【JSON 结构】
根对象字段：id（小写字母、数字和连字符）、title、subject、grade、school、durationMinutes（数字）、totalPoints（数字）、description、questions（按原卷顺序排列的数组）。
每道题字段：id（从 1 开始的连续整数）、section、type（single-choice | multiple-choice | fill-blank | long-answer）、question、formula（如无则省略）、options（选择题使用 [{ "key": "A", "text": "选项内容" }]，其余题型省略）、correctAnswer（字符串或字符串数组；选择题使用选项键）、points（数字）、explanation。

【完整性与准确性】
1. 在转录范围内逐一核对原卷题号，保留所有题目、小问和依赖的材料。禁止漏题、截断、合并独立题目或省略选项。
2. 清除题干和选项内嵌的答案提示，保留原有填空或括号。答案只写入 correctAnswer 和 explanation。
3. 完整保留中英双语文字及其顺序。代码使用带语言标记的 Markdown 围栏，保留缩进与换行。公式使用标准 LaTeX，行内为 $...$，独立公式为 $$...$$。准确转录表格，并描述解题所需的图示、标注和数值。
4. 解析务求简明、准确。选择题和填空题用 1–2 句说明依据；解答题列出清晰、可复核的关键推导步骤。
5. 所有字段严格零 Emoji。写入合法 JSON，正确转义 LaTeX 反斜杠、引号和换行，不加 Markdown 围栏。

不要创建 index.html，不要运行 Playwright 或任何质检脚本，写完指定 JSON 后立即输出简短完成摘要并结束。`;
}

async function runAgyInvocation(
  workspace: PreparedWorkspace,
  model: string,
  prompt: string,
  outManifestPath: string,
  reportProgress: (manifestStarted: boolean, elapsed: number) => void,
): Promise<void> {
  const release = await acquireSlot();
  try {
    rmSync(outManifestPath, { force: true });
    const agyBin = process.env.AGY_BIN || '/usr/local/bin/agy';
    const timeoutSeconds = Math.max(120, Number(process.env.AGY_TIMEOUT_SECONDS || DEFAULT_TIMEOUT_SECONDS));
    const args = [
      '--print-timeout', `${timeoutSeconds}s`,
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--disable-slash-commands',
      '--dangerously-skip-permissions',
      '--model', model,
      '--add-dir', workspace.jobDir,
    ];

    const startedAt = Date.now();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(agyBin, args, {
        cwd: workspace.jobDir,
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdoutBuf = '';
      let stderrTail = '';
      let resultStatus: string | undefined;
      let resultError: string | undefined;
      let manifestStarted = false;
      let timedOut = false;
      const report = () => reportProgress(manifestStarted, Math.round((Date.now() - startedAt) / 1000));
      report();
      const heartbeat = setInterval(() => {
        manifestStarted ||= existsSync(outManifestPath);
        report();
      }, 5000);

      const hardTimer = setTimeout(() => {
        clearInterval(heartbeat);
        timedOut = true;
        try { child.kill('SIGKILL'); } catch {}
      }, (timeoutSeconds + 30) * 1000);

      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdoutBuf += chunk;
        const lines = stdoutBuf.split('\n');
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          const parsed = parseAgyStreamEvent(line);
          if (parsed.kind === 'step' && parsed.stage === 'designing') {
            manifestStarted = true;
            report();
          } else if (parsed.kind === 'result') {
            resultStatus = parsed.status;
            resultError = parsed.error;
          }
        }
      });

      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-1000);
      });

      child.on('error', (err) => {
        clearInterval(heartbeat);
        clearTimeout(hardTimer);
        reject(new Error(`无法启动 Antigravity (${agyBin}): ${err.message}`));
      });

      child.on('close', (code) => {
        clearInterval(heartbeat);
        clearTimeout(hardTimer);
        if (timedOut) {
          reject(new Error(`Antigravity 处理超时 (${timeoutSeconds}s)`));
          return;
        }
        if (resultStatus && resultStatus !== 'SUCCESS') {
          reject(new Error(resultError || `Antigravity 执行失败 (${resultStatus})`));
          return;
        }
        if (code !== 0) {
          reject(new Error(resultError || `Antigravity 异常退出 (code=${code}): ${stderrTail.slice(-300)}`));
          return;
        }
        resolve();
      });

      const payload = JSON.stringify({
        event: 'user',
        message: { role: 'user', content: prompt },
      });
      // An early subprocess exit can close stdin before the prompt is sent.
      child.stdin.on('error', () => {});
      child.stdin.end(payload + '\n');
    });
  } finally {
    release();
  }
}

export async function runAntigravityPaperPipeline(params: {
  jobId: string;
  fileName: string;
  rawContent?: string | Buffer | Uint8Array;
  onProgress: (update: AgyProgressUpdate) => void;
}): Promise<AntigravityRunResult> {
  const { jobId, fileName, rawContent, onProgress } = params;
  const model = process.env.AGY_MODEL || DEFAULT_MODEL;

  onProgress({
    status: 'parsing',
    agentRole: 'Ingestion',
    title: '预处理原始文档',
    message: '正在提取文档文本，并为 PDF 渲染页面图像…',
    percent: 16,
    liveActivity: `正在预处理 ${fileName}…`,
  });

  const workspace = await prepareJobWorkspace(jobId, fileName, rawContent);
  const pageHint = workspace.pageImages.length > 0 ? `${workspace.pageImages.length} 张页面图像` : workspace.safeName;
  let currentStage: Pick<AgyProgressUpdate, 'status' | 'title' | 'percent'> = {
    status: 'understanding',
    title: '核对题目与推导答案',
    percent: 36,
  };

  function reportModelProgress(message: string, percent = currentStage.percent) {
    onProgress({ ...currentStage, agentRole: 'Knowledge & Asset', message, percent, liveActivity: message });
  }
  reportModelProgress(`已完成预处理（${pageHint}），等待 ${model} 调度…`);

  const outHtmlPath = join(workspace.outputDir, 'index.html');
  const outManifestPath = join(workspace.outputDir, 'manifest.json');
  rmSync(outHtmlPath, { force: true });
  rmSync(outManifestPath, { force: true });

  let manifest: SamplePaper;
  if (workspace.pageImages.length > 10) {
    const batchCount = Math.ceil(workspace.pageImages.length / BATCH_PAGE_COUNT);
    let completed = 0;
    const batches = Array.from({ length: batchCount }, async (_, index) => {
      const batchIndex = index + 1;
      const start = index * BATCH_PAGE_COUNT;
      const end = Math.min(start + BATCH_PAGE_COUNT, workspace.pageImages.length);
      const batchPath = join(workspace.outputDir, `manifest-batch-${batchIndex}.json`);
      const prompt = buildAntigravityPrompt(workspace, fileName, batchPath, { start, end });
      await runAgyInvocation(workspace, model, prompt, batchPath, (_manifestStarted, elapsed) => {
        reportModelProgress(
          `${model} 正在处理第 ${start + 1}–${end} 页（已完成 ${completed}/${batchCount} 批，本批已运行 ${elapsed}s）`,
          36 + Math.round(32 * completed / batchCount),
        );
      });
      completed += 1;
      reportModelProgress(`已完成 ${completed}/${batchCount} 批`, 36 + Math.round(32 * completed / batchCount));
      return batchPath;
    });
    // Wait for all invocations to release their slots, including when a batch fails.
    const results = await Promise.allSettled(batches);
    const batchPaths = results.map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    manifest = mergeAntigravityBatchManifests(batchPaths);
  } else {
    const prompt = buildAntigravityPrompt(workspace, fileName, outManifestPath);
    await runAgyInvocation(workspace, model, prompt, outManifestPath, (manifestStarted, elapsed) => {
      if (manifestStarted) currentStage = { status: 'designing', title: '写入 manifest.json', percent: 68 };
      reportModelProgress(`${model} 正在${currentStage.title}（已运行 ${elapsed}s）`);
    });
    manifest = loadAntigravityManifest(outManifestPath);
  }
  return finalizeAntigravityPaper(manifest, workspace.outputDir, onProgress);
}
