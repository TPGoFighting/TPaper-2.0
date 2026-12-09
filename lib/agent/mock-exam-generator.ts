import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withoutEmoji } from '../emoji';
import { callQwenLLM, extractJsonFromMarkdown, type ChatMessage } from '../llm/client';
import type { MockDifficulty, MockScale, PaperGenerationKind, Question, SamplePaper } from '../types/paper';
import { extractAntigravityApiManifest, repairMissingAnswers } from './antigravity-api-runner';
import {
  acquirePdfSlot,
  callAntigravityMessages,
  chunkTextByLimit,
  configuredApiTimeout,
  extractPdfText,
  imageBlock,
  isAntigravityApiEngineEnabled,
  isRealAnswer,
  isUpstreamUnavailableError,
  RAISED_MAX_TOKENS,
  readInteger,
  runWorkerPool,
  toOpenAiMessages,
  type ApiMessage,
  type ContentBlock,
} from './llm-transport';
import {
  extractAntigravityDocxText,
  finalizeAntigravityPaper,
  mergeAntigravityBatchObjects,
  renderAntigravityPdfPages,
  type AgyProgressUpdate,
  type AntigravityRunResult,
} from './paper-extract-utils';
import { extractHtmlDocumentText, intakeDocument, intakeDocuments } from './document-intake';
import { extractDeterministicRubric } from './exam-rubric';
import { isImageExtension, normalizeImageForLlm, resolveUploadFileName } from './file-type';
import { sanitizePassages, sanitizePresentation, sanitizeStudyAnnotations } from './latex-sanitize';
import { ANSWER_FIGURE_FORMAT, PAPER_FORMAT_RULES } from './paper-format-prompt';
import { understandPaperWithLLM } from './paper-understanding';
import type { ExamRubric, MockExamOptions, UploadedSourceFile } from './types';

type Message = ApiMessage;

interface BlueprintItem {
  slot: number;
  section: string;
  type: Question['type'];
  points: number;
  topic: string;
  difficulty: MockDifficulty;
  instruction: string;
  passageGroup?: string;
  sourceQuestionId?: number;
}

interface ExamBlueprint {
  title: string;
  subject: string;
  grade: string;
  school?: string;
  durationMinutes: number;
  totalPoints: number;
  description: string;
  items: BlueprintItem[];
}

interface ExtractedTopics {
  topics: Array<{
    name: string;
    keyPoints?: string[];
    formulas?: string[];
    examples?: string[];
  }>;
  examRules?: string[];
}

const MATERIAL_CHUNK_SIZE = 4500;
const MAX_MATERIAL_CHUNKS = 14;
const MAX_MATERIAL_PDF_PAGES = 100;
const DIFFICULTY_LABELS: Record<MockDifficulty, string> = {
  easy: '基础巩固（偏概念理解与基础计算，难度温和）',
  standard: '标准考试（贴近常规期中/期末或水平考试难度）',
  hard: '拔高冲刺（增加综合推导、跨章节结合与易错陷阱）',
};

function sanitizeFocusNote(note?: string): string {
  return typeof note === 'string' ? withoutEmoji(note).trim().slice(0, 300) : '';
}

function normalizeDifficulty(value?: MockDifficulty): MockDifficulty {
  return value === 'easy' || value === 'hard' ? value : 'standard';
}

function normalizeScale(mode: MockExamOptions['mode'], value?: MockScale): MockScale {
  if (mode === 'mock-material') {
    if (value === 'custom' || value === 'quiz' || value === 'standard') return value;
    return 'material';
  }
  if (value === 'material' || value === 'custom' || value === 'quiz' || value === 'standard') {
    return value;
  }
  return 'match';
}

async function callMockJson({
  system,
  messages,
  maxTokens,
  timeoutMs,
  model,
  skipAntigravity,
  onFallback,
}: {
  system: string;
  messages: Message[];
  maxTokens?: number;
  timeoutMs?: number;
  model?: string;
  skipAntigravity?: boolean;
  onFallback?: () => void;
}): Promise<Record<string, unknown>> {
  if (isAntigravityApiEngineEnabled() && !skipAntigravity) {
    try {
      const result = await callAntigravityMessages({
        system,
        messages,
        maxTokens,
        timeoutMs,
        reasoningEffort: 'low',
        ...(model ? { model } : {}),
      });
      if (result && typeof result === 'object' && !Array.isArray(result)) {
        return result as Record<string, unknown>;
      }
      throw new Error('Antigravity API 未返回有效的 JSON 对象');
    } catch (error) {
      if (!process.env.QWEN_API_KEY?.trim() || !isUpstreamUnavailableError(error)) {
        throw error;
      }
      console.warn('Antigravity API 不可用，自动降级至 Qwen 继续生成模拟卷:', error instanceof Error ? error.message : error);
      onFallback?.();
    }
  }

  const qwenMessages = toOpenAiMessages(system, messages, 'system') as ChatMessage[];
  const hasImage = messages.some((message) =>
    Array.isArray(message.content) && message.content.some((block) => block.type === 'image'),
  );
  const qwenTimeoutMs = Math.max(timeoutMs ?? 150_000, 150_000);
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await callQwenLLM(qwenMessages, {
        maxTokens: Math.min(maxTokens ?? 4096, 8192),
        timeoutMs: qwenTimeoutMs,
        jsonMode: !hasImage,
        ...(hasImage && !process.env.QWEN_MODEL ? { model: 'qwen-vl-max-latest' } : {}),
      });
      const parsed = extractJsonFromMarkdown<unknown>(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      throw new Error('模型未返回有效的 JSON 对象');
    } catch (error) {
      lastError = error;
      if (attempt === 1) throw error;
    }
  }
  throw lastError;
}

function chunkTextUniformly(text: string): string[] {
  const cleaned = withoutEmoji(text).trim();
  const chunks = chunkTextByLimit(cleaned, MATERIAL_CHUNK_SIZE);
  if (chunks.length <= MAX_MATERIAL_CHUNKS) return chunks;
  // Uniformly sample across the full document so beginning, middle, and end topics are covered.
  return Array.from({ length: MAX_MATERIAL_CHUNKS }, (_, index) => {
    const pick = Math.min(chunks.length - 1, Math.floor(index * chunks.length / MAX_MATERIAL_CHUNKS));
    return chunks[pick];
  });
}

async function prepareMaterialContent(
  fileName: string,
  rawContent: string | Buffer | Uint8Array,
  mimeType?: string,
): Promise<{ text?: string; textChunks?: string[]; imageBatches?: ContentBlock[][] }> {
  const { ext } = resolveUploadFileName(fileName, rawContent, mimeType);
  const bytes = Buffer.isBuffer(rawContent) ? rawContent : Buffer.from(rawContent);
  if (isImageExtension(ext)) {
    const normalized = await normalizeImageForLlm(bytes, ext);
    return { imageBatches: [[imageBlock(normalized.bytes, normalized.mediaType)]] };
  }
  if (ext === '.txt' || ext === '.md') {
    const text = withoutEmoji(bytes.toString('utf8')).trim();
    if (!text) throw new Error('学习资料内容为空，无法生成模拟卷');
    return { text, textChunks: chunkTextUniformly(text) };
  }
  if (ext === '.html' || ext === '.htm') {
    const text = withoutEmoji(extractHtmlDocumentText(bytes.toString('utf8'))).trim();
    if (!text) throw new Error('HTML 资料中未提取到有效文本内容，无法生成模拟卷');
    return { text, textChunks: chunkTextUniformly(text) };
  }
  if (ext !== '.pdf' && ext !== '.docx') {
    throw new Error(`暂不支持此资料文件类型：${ext || '无扩展名'}`);
  }

  if (ext === '.pdf') {
    const release = await acquirePdfSlot();
    let pdf: Awaited<ReturnType<typeof extractPdfText>> | undefined;
    try {
      pdf = await extractPdfText(bytes).catch(() => undefined);
    } finally {
      release();
    }
    if (pdf?.total !== undefined && pdf.total > MAX_MATERIAL_PDF_PAGES) {
      throw new Error(`资料 PDF 共有 ${pdf.total} 页，最多支持 ${MAX_MATERIAL_PDF_PAGES} 页`);
    }
    const extracted = withoutEmoji(pdf?.text ?? '').trim();
    if (extracted.replace(/\s+/g, '').length >= 200) {
      return { text: extracted, textChunks: chunkTextUniformly(extracted) };
    }

    // Scanned PDF fallback: render page images (up to 32 pages).
    if (pdf?.total !== undefined && pdf.total > 32) {
      throw new Error(`扫描版 PDF 共有 ${pdf.total} 页，最多支持 32 页`);
    }
    const directory = await mkdtemp(join(tmpdir(), 'tpaper-mock-pdf-'));
    const inputPath = join(directory, 'material.pdf');
    const releaseRender = await acquirePdfSlot();
    try {
      await writeFile(inputPath, bytes);
      const pageFiles = await renderAntigravityPdfPages(inputPath, directory, directory, pdf?.total);
      if (!pageFiles.length) throw new Error('未能从资料 PDF 提取有效内容');
      const blocks: ContentBlock[] = [];
      for (const pageFile of pageFiles) {
        blocks.push(imageBlock(await readFile(pageFile), 'image/jpeg'));
      }
      const imageBatches: ContentBlock[][] = [];
      for (let i = 0; i < blocks.length; i += 4) {
        imageBatches.push(blocks.slice(i, i + 4));
      }
      return { imageBatches };
    } finally {
      releaseRender();
      await rm(directory, { recursive: true, force: true });
    }
  }

  // DOCX
  const directory = await mkdtemp(join(tmpdir(), 'tpaper-mock-docx-'));
  const inputPath = join(directory, 'material.docx');
  const extractedPath = join(directory, 'extracted.txt');
  try {
    await writeFile(inputPath, bytes);
    await extractAntigravityDocxText(inputPath, extractedPath, directory);
    const text = withoutEmoji(await readFile(extractedPath, 'utf8')).trim();
    if (!text) throw new Error('未能从 DOCX 资料提取有效文本');
    return { text, textChunks: chunkTextUniformly(text) };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function prepareMaterialSources(
  fileName: string,
  rawContent?: string | Buffer | Uint8Array,
  sourceFiles?: UploadedSourceFile[],
): Promise<{ text?: string; textChunks?: string[]; imageBatches?: ContentBlock[][] }> {
  const files: UploadedSourceFile[] = sourceFiles?.length
    ? sourceFiles
    : (rawContent?.length ? [{ fileName, content: rawContent }] : []);
  if (!files.length) throw new Error('学习资料内容为空，无法生成模拟卷');

  const textParts: string[] = [];
  const allImages: ContentBlock[] = [];
  for (const file of files) {
    const part = await prepareMaterialContent(file.fileName, file.content, file.mimeType);
    if (part.text?.trim()) {
      textParts.push(files.length > 1 ? `【资料文件：${withoutEmoji(file.fileName)}】\n${part.text.trim()}` : part.text.trim());
    }
    if (part.imageBatches?.length) {
      for (const batch of part.imageBatches) {
        for (const block of batch) {
          if (allImages.length >= 32) break;
          allImages.push(block);
        }
      }
    }
  }

  const combinedText = textParts.join('\n\n');
  const textChunks = combinedText ? chunkTextUniformly(combinedText) : undefined;
  const imageBatches: ContentBlock[][] = [];
  for (let i = 0; i < allImages.length; i += 4) {
    imageBatches.push(allImages.slice(i, i + 4));
  }
  if (!textChunks?.length && !imageBatches.length) {
    throw new Error('未能从资料中提取可用内容');
  }
  return {
    ...(combinedText ? { text: combinedText } : {}),
    ...(textChunks?.length ? { textChunks } : {}),
    ...(imageBatches.length ? { imageBatches } : {}),
  };
}

const TOPIC_MAP_SYSTEM = String.raw`你负责从学习资料片段中提炼可出题的核心知识大纲，并识别资料中是否规定了试卷结构。只输出合法 JSON 对象，格式为：
{"examRules":["若资料规定了题型、题量、分值分布、及格线或考试时长则逐条列出，无明确规定则返回空数组"],"topics":[{"name":"知识主题","keyPoints":["核心考点1","核心考点2"],"formulas":["关键公式（用$...$包裹）"],"examples":["典型题型或应用"]}]}`;

async function extractKnowledgeOutline({
  fileName,
  material,
  concurrency,
  timeoutMs,
  onChunkDone,
  onFallback,
}: {
  fileName: string;
  material: Awaited<ReturnType<typeof prepareMaterialContent>>;
  concurrency: number;
  timeoutMs: number;
  onChunkDone: (completed: number, total: number) => void;
  onFallback?: () => void;
}): Promise<string> {
  if (material.text && material.text.length <= 5000 && !material.imageBatches?.length) {
    return material.text;
  }

  const textTasks: ContentBlock[][] = (material.textChunks ?? []).map((chunk, index, all) => [{
    type: 'text',
    text: `资料文件：${withoutEmoji(fileName)}（第 ${index + 1}/${all.length} 段）\n\n${chunk}`,
  }]);
  const imageTasks: ContentBlock[][] = (material.imageBatches ?? []).map((batch, index, all) => [
    { type: 'text', text: `资料图像：${withoutEmoji(fileName)}（第 ${index + 1}/${all.length} 组）` },
    ...batch,
  ]);
  const tasks: ContentBlock[][] = [...textTasks, ...imageTasks];

  if (!tasks.length) throw new Error('未能从资料中提取可用内容');

  const results = await runWorkerPool(
    tasks.length,
    concurrency,
    async (index): Promise<ExtractedTopics> => {
      const parsed = await callMockJson({
        system: TOPIC_MAP_SYSTEM,
        messages: [{ role: 'user', content: tasks[index] }],
        maxTokens: 4096,
        timeoutMs,
        onFallback,
      });
      return {
        topics: Array.isArray(parsed.topics) ? parsed.topics as ExtractedTopics['topics'] : [],
        examRules: Array.isArray(parsed.examRules)
          ? parsed.examRules.filter((rule): rule is string => typeof rule === 'string' && Boolean(rule.trim()))
          : [],
      };
    },
    onChunkDone,
  );

  const allTopics = results.flatMap((entry) => entry?.topics ?? []);
  const allExamRules = [...new Set(results.flatMap((entry) => entry?.examRules ?? []))];
  if (!allTopics.length && !allExamRules.length && material.text) {
    return material.text.slice(0, 6000);
  }
  return JSON.stringify({
    topics: allTopics,
    ...(allExamRules.length ? { examRules: allExamRules } : {}),
  });
}

const MOCK_QUESTION_MIX = '按整卷规划选择题，让正确答案位置在 A/B/C/D 间尽量均匀分布，禁止连续超过两道选择题使用相同答案（多选按完整答案组合比较）。对于编程应用开发类科目，安排代码关键填空题（fill-blank）和概念辨析多选题（multiple-choice）。需要学生在手机上输入几十行代码的主观大题必须少于全卷题量的一半。';

function buildBlueprintSystemPrompt(mode: MockExamOptions['mode'], hasRubric: boolean): string {
  const rubricRule = hasRubric
    ? '\n若提供 examRubric，请融合各参考卷，严格遵循其 typeMix、sectionWeights、difficultyMix 和 styleNotes。medium 对应题项的 standard。若有 targetQuestionCount、targetTotalPoints 或 targetDurationMinutes，必须严格匹配。若用户自定义题量，按比例调整各题型题数。sourceQuestionId 仅用于主参考卷的题目。'
    : '';
  if (mode === 'mock-material') {
    return String.raw`你是经验丰富的学科命题专家，请根据学习资料提炼的知识点与要求，规划一份结构合理、覆盖全面的模拟试卷命题蓝图。
只输出一个合法 JSON 对象，无 Markdown 围栏或多余文字。格式如下：
{
  "title": "模拟试卷标题（体现学科与“模拟试卷”）",
  "subject": "学科名称",
  "grade": "学段或年级",
  "school": "通用",
  "durationMinutes": 90,
  "totalPoints": 100,
  "description": "试卷考查范围与题型说明",
  "items": [
    {
      "slot": 1,
      "section": "一、选择题",
      "type": "single-choice",
      "points": 4,
      "topic": "对应知识点",
      "difficulty": "standard",
      "instruction": "具体命题要求（考法、条件设定、区分度）",
      "passageGroup": "可选，仅当多题共用阅读/完形/材料时填写同一组名如 p1"
    }
  ]
}
规则：
1. items 题量与题型结构严格遵循 scaleGuide（若指定了 targetQuestionCount 则严格匹配该题量，若未指定则按资料 examRules 或 customSpec 确定且不超过 40 题），题号 slot 从 1 连续递增。
2. type 只能是 single-choice、multiple-choice、fill-blank、long-answer。
3. 尽量均匀覆盖所有主要知识点，避免多题重复考查完全相同的细节点。
4. ${MOCK_QUESTION_MIX} 在各选择题的 instruction 中写明规划的正确选项位置，供分批出题时使用。
5. 严格零 Emoji。${rubricRule}`;
  }

  return String.raw`你是经验丰富的学科命题专家，请根据提供的参考试卷（或错题清单）规划一份高质量“同款变式模拟试卷”命题蓝图。
只输出一个合法 JSON 对象，无 Markdown 围栏或多余文字。格式如下：
{
  "title": "模拟试卷标题（基于原卷命名并标注“模拟卷”或“错题变式强化卷”）",
  "subject": "学科名称",
  "grade": "学段或年级",
  "school": "原卷学校或通用",
  "durationMinutes": 90,
  "totalPoints": 100,
  "description": "模拟卷定位与变式覆盖说明",
  "items": [
    {
      "slot": 1,
      "section": "一、选择题",
      "type": "single-choice",
      "points": 4,
      "topic": "对应原题考点",
      "difficulty": "standard",
      "instruction": "明确如何基于对应原题出变式题：保留核心考点与题型，必须更换情境、数值、函数/图形或干扰项，严禁照抄原题干或选项",
      "passageGroup": "可选，若原题共用阅读材料则保持同一组名如 p1",
      "sourceQuestionId": 1
    }
  ]
}
规则：
1. items 题量与题型结构严格遵循 scaleGuide（若指定了 targetQuestionCount 则严格匹配该题量，若未指定则按资料/自定义标准确定且不超过 40 题），题号 slot 从 1 连续递增。
2. type 只能是 single-choice、multiple-choice、fill-blank、long-answer。
3. 若指定了错题列表，所有题目都必须围绕这些错题的薄弱考点设计变式巩固题。
4. 若原卷为英语试卷或英文专业课试卷，保持原卷语种与材料题风格。
5. ${MOCK_QUESTION_MIX} 编程应用开发类变式允许把长代码题改为同考点填空或多选。在各选择题的 instruction 中写明规划的正确选项位置，供分批出题时使用。
6. 严格零 Emoji。${rubricRule}`;
}

function summarizeSourcePaperForBlueprint(
  sourcePaper: SamplePaper,
  selectedQuestions: Question[],
): Record<string, unknown> {
  return {
    title: sourcePaper.title,
    subject: sourcePaper.subject,
    grade: sourcePaper.grade,
    school: sourcePaper.school,
    durationMinutes: sourcePaper.durationMinutes,
    totalPoints: sourcePaper.totalPoints,
    questions: selectedQuestions.map((q) => ({
      id: q.id,
      section: q.section,
      type: q.type,
      points: q.points,
      passageId: q.passageId,
      question: q.question.slice(0, 260),
      formula: q.formula?.slice(0, 120),
    })),
  };
}

function resolveTargetBlueprintSpec(
  mode: MockExamOptions['mode'],
  scale: MockScale,
  sourcePaper?: SamplePaper,
  wrongQuestionIds?: number[],
  customQuestionCount?: number,
  customSpec?: string,
  examRubric?: ExamRubric,
): {
  targetCount?: number;
  targetPoints?: number;
  durationMinutes?: number;
  scaleGuide: string;
  selectedQuestions: Question[];
  isWrongReview: boolean;
} {
  const wrongSet = new Set(Array.isArray(wrongQuestionIds) ? wrongQuestionIds : []);
  const wrongMatches = sourcePaper && wrongSet.size
    ? sourcePaper.questions.filter((q) => wrongSet.has(q.id))
    : [];
  const isWrongReview = wrongMatches.length > 0;
  const selectedQuestions = sourcePaper
    ? (isWrongReview ? wrongMatches : sourcePaper.questions)
    : [];

  if (examRubric && !isWrongReview && customQuestionCount === undefined) {
    const { questionCount, totalPoints, durationMinutes } = examRubric;
    return {
      targetCount: questionCount,
      targetPoints: totalPoints,
      durationMinutes,
      scaleGuide: `按参考卷考情命题，严格匹配 ${questionCount} 题、${totalPoints} 分、${durationMinutes} 分钟。`,
      selectedQuestions,
      isWrongReview,
    };
  }

  if (scale === 'custom' || (examRubric && !isWrongReview && customQuestionCount !== undefined)) {
    const targetCount = customQuestionCount;
    const guideParts = ['请严格按照用户提供的自定义命题标准规划题型、题量、分值与时长。'];
    if (customQuestionCount) guideParts.push(`目标总题量严格为 ${customQuestionCount} 题。`);
    if (customSpec) guideParts.push(`用户自定义标准：${customSpec}。`);
    if (!customQuestionCount && !customSpec) guideParts.push('若未指定具体题型与数量，请设计约 15 题、结构均衡的模拟卷。');
    return {
      targetCount,
      scaleGuide: guideParts.join(' '),
      selectedQuestions,
      isWrongReview,
    };
  }

  if (scale === 'material') {
    return {
      scaleGuide: '请严格按照学习资料中规定的考试结构、题型、题量、分值分配与考试时长来规划蓝图（包括 examRules 或资料原文说明）；如果资料未明确规定题型或题量，请结合资料体量设计一套 12~20 题、结构均衡的完整模拟卷。',
      selectedQuestions,
      isWrongReview,
    };
  }

  if (mode === 'mock-material' || !sourcePaper) {
    if (scale === 'quiz') {
      return {
        targetCount: 10,
        targetPoints: 50,
        durationMinutes: 45,
        scaleGuide: '10 题小测（总分 50 分，45 分钟）。',
        selectedQuestions: [],
        isWrongReview: false,
      };
    }
    return {
      targetCount: 20,
      targetPoints: 100,
      durationMinutes: 90,
      scaleGuide: '20 题标准模拟卷（总分 100 分，90 分钟）。',
      selectedQuestions: [],
      isWrongReview: false,
    };
  }

  let targetCount: number;
  if (scale === 'quiz') {
    targetCount = Math.min(10, Math.max(4, isWrongReview ? selectedQuestions.length * 2 : 10));
  } else if (scale === 'standard') {
    targetCount = Math.min(20, Math.max(6, isWrongReview ? selectedQuestions.length * 2 : 20));
  } else {
    targetCount = isWrongReview
      ? Math.min(20, Math.max(selectedQuestions.length, selectedQuestions.length <= 8 ? selectedQuestions.length * 2 : selectedQuestions.length))
      : Math.max(1, Math.min(40, sourcePaper.questions.length));
  }

  const targetPoints = scale === 'match' && !isWrongReview
    ? (sourcePaper.totalPoints || selectedQuestions.reduce((sum, q) => sum + q.points, 0) || targetCount * 5)
    : targetCount * 5;
  const durationMinutes = scale === 'match' && !isWrongReview
    ? (sourcePaper.durationMinutes || 90)
    : scale === 'quiz' ? 45 : 90;

  return {
    targetCount,
    targetPoints,
    durationMinutes,
    scaleGuide: scale === 'match'
      ? `与参考原卷结构一致（目标 ${targetCount} 题，总分 ${targetPoints} 分，时长 ${durationMinutes} 分钟）。`
      : `目标 ${targetCount} 题，总分 ${targetPoints} 分。`,
    selectedQuestions,
    isWrongReview,
  };
}

function normalizeBlueprint(raw: Record<string, unknown>, fallbackTitle: string, difficulty: MockDifficulty, targetCount?: number): ExamBlueprint {
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  if (!rawItems.length) throw new Error('命题蓝图未返回有效题项');

  const limit = targetCount ? Math.max(targetCount, rawItems.length) : 40;
  const items: BlueprintItem[] = rawItems.slice(0, limit).map((entry, idx) => {
    const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const rawType = typeof rec.type === 'string' ? rec.type.trim() : 'single-choice';
    const type: Question['type'] = rawType === 'multiple-choice' || rawType === 'fill-blank' || rawType === 'long-answer'
      ? rawType : 'single-choice';
    const rawDiff = rec.difficulty;
    const itemDiff: MockDifficulty = rawDiff === 'easy' || rawDiff === 'hard' || rawDiff === 'standard' ? rawDiff : difficulty;
    const points = typeof rec.points === 'number' && Number.isFinite(rec.points) && rec.points > 0 ? Math.round(rec.points) : 5;
    return {
      slot: idx + 1,
      section: withoutEmoji(typeof rec.section === 'string' && rec.section.trim() ? rec.section.trim() : '一、模拟试题'),
      type,
      points,
      topic: withoutEmoji(typeof rec.topic === 'string' && rec.topic.trim() ? rec.topic.trim() : '核心考点'),
      difficulty: itemDiff,
      instruction: withoutEmoji(typeof rec.instruction === 'string' && rec.instruction.trim() ? rec.instruction.trim() : '结合考点命制一道原创题目'),
      ...(typeof rec.passageGroup === 'string' && rec.passageGroup.trim() ? { passageGroup: withoutEmoji(rec.passageGroup.trim()) } : {}),
      ...(typeof rec.sourceQuestionId === 'number' && Number.isFinite(rec.sourceQuestionId) ? { sourceQuestionId: rec.sourceQuestionId } : {}),
    };
  });

  return {
    title: withoutEmoji(typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : fallbackTitle),
    subject: withoutEmoji(typeof raw.subject === 'string' && raw.subject.trim() ? raw.subject.trim() : '综合学科'),
    grade: withoutEmoji(typeof raw.grade === 'string' && raw.grade.trim() ? raw.grade.trim() : '通用'),
    school: withoutEmoji(typeof raw.school === 'string' && raw.school.trim() ? raw.school.trim() : '通用'),
    durationMinutes: typeof raw.durationMinutes === 'number' && raw.durationMinutes > 0 ? Math.round(raw.durationMinutes) : 90,
    totalPoints: items.reduce((sum, item) => sum + item.points, 0),
    description: withoutEmoji(typeof raw.description === 'string' ? raw.description.trim() : ''),
    items,
  };
}

function groupBlueprintBatches(items: BlueprintItem[]): BlueprintItem[][] {
  const batches: BlueprintItem[][] = [];
  let current: BlueprintItem[] = [];
  let currentGroup: string | undefined;

  for (const item of items) {
    const samePassage = Boolean(item.passageGroup && currentGroup && item.passageGroup === currentGroup);
    const groupChanged = Boolean(item.passageGroup && currentGroup && item.passageGroup !== currentGroup);
    const nonPassageLimit = current.some((entry) => entry.type === 'long-answer') || item.type === 'long-answer' ? 2 : 3;
    const reachesLimit = !samePassage && current.length >= nonPassageLimit;
    if (current.length > 0 && (groupChanged || reachesLimit || current.length >= 5)) {
      batches.push(current);
      current = [];
    }
    current.push(item);
    currentGroup = item.passageGroup;
  }
  if (current.length) batches.push(current);
  return batches;
}

const BATCH_GENERATE_SYSTEM = String.raw`你负责严格按照给定的命题蓝图（items）命制原创模拟试题。只输出一个合法 JSON 对象，无 Markdown 外层围栏或多余文字。
输出格式：
{
  "passages": { "p1": { "title": "材料标题", "content": "材料全文" } },
  "questions": [
    {
      "id": 1,
      "section": "与蓝图一致的 section",
      "type": "single-choice | multiple-choice | fill-blank | long-answer",
      "question": "完整题干（禁止预填答案；填空题保留下划线 ____ ）",
      "formula": "可选，核心公式（不含 $$，不含答案）",
      "passageId": "可选，若属于蓝图中的 passageGroup 则填对应键名",
      "options": [{ "key": "A", "text": "选项A" }, { "key": "B", "text": "选项B" }, { "key": "C", "text": "选项C" }, { "key": "D", "text": "选项D" }],
      "correctAnswer": "单选填 'A'~'D'，多选填 ['A','C']，填空和解答题给出明确可核对的标准答案/核心要点",
      "points": 5,
      "explanation": "精炼核心考点与解题思路（2-3句，不超过120字）",
      "answerFigure": { "svg": "可选静态 SVG，必须含 viewBox", "caption": "可选图示说明" },
      "presentation": { "layout": "standard | compact-grid | derivation | code-trace | reading-split | diagram-focus", "optionColumns": 1 },
      "annotations": [
        { "color": "orange", "label": "关键思路", "text": "用一句话点明破题突破口（严禁 Emoji）" },
        { "color": "blue", "label": "核心要素", "text": "指出关键已知条件或核心公式依据" },
        { "color": "red", "label": "易错陷阱", "text": "提醒边界条件或常见误区" }
      ]
    }
  ]
}
硬性约束：
1. 本批 items 中的每一项都必须恰好生成 1 道题，保持相同的 section、type、points 和顺序。
2. 单选题和多选题必须提供 4 个各自表达完整的选项 A/B/C/D；单选恰有一个正确项，多选需要多个独立正确项。严禁在题干中重复列出选项。按 instruction 中规划的位置设计正确项及干扰项。
3. 所有题目和数值必须反复验算后再填 correctAnswer，严禁填“略”、“见解析”或“无”。
4. 数学表达式与符号统一使用 $...$ 或 $$...$$，美元符号内侧禁止留空格；JSON 字符串中的 LaTeX 反斜杠必须双写，例如 "$\\frac{1}{2}$"。
5. 若同批包含多个共材小题（同一 passageGroup），需原创一份完整且自然的高质量材料放到 passages 中，并用 passageId 关联。
6. 为每题给出符合题型视觉特点的 presentation（短选项设 optionColumns:2 与 layout:"compact-grid"；推导大题设 "derivation"；代码题设 "code-trace"；阅读题设 "reading-split"；其余 "standard"）与 2-3 条橘/蓝/红三色 annotations。
7. 所有字段严格零 Emoji，不要输出 answerFromSource。
${MOCK_QUESTION_MIX}
${PAPER_FORMAT_RULES}
${ANSWER_FIGURE_FORMAT} 仅在图示有助于理解时提供，禁止脚本、事件属性与外部资源。`;

function bigrams(text: string): Set<string> {
  const normalized = text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const grams = new Set<string>();
  for (let i = 0; i < normalized.length - 1; i++) {
    grams.add(normalized.slice(i, i + 2));
  }
  return grams;
}

function jaccardSimilarity(a: string, b: string): number {
  const setA = bigrams(a);
  const setB = bigrams(b);
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  for (const gram of setA) {
    if (setB.has(gram)) intersection++;
  }
  return intersection / (setA.size + setB.size - intersection);
}

function findTooSimilarSource(candidate: string, sourceQuestions: Question[]): Question | undefined {
  for (const src of sourceQuestions) {
    if (jaccardSimilarity(candidate, src.question) > 0.85) {
      return src;
    }
  }
  return undefined;
}

export async function runMockExamPipeline({
  jobId,
  fileName,
  rawContent,
  sourceFiles,
  sourcePaper,
  mockOptions,
  onProgress,
}: {
  jobId: string;
  fileName: string;
  rawContent?: string | Buffer | Uint8Array;
  sourceFiles?: UploadedSourceFile[];
  sourcePaper?: SamplePaper;
  mockOptions: MockExamOptions;
  onProgress: (update: AgyProgressUpdate) => void;
}): Promise<AntigravityRunResult> {
  const mode = mockOptions.mode;
  const difficulty = normalizeDifficulty(mockOptions.difficulty);
  const scale = normalizeScale(mode, mockOptions.scale);
  const customSpec = sanitizeFocusNote(mockOptions.customSpec);
  const focusNote = sanitizeFocusNote(mockOptions.focusNote);
  const concurrency = Math.max(1, Math.min(12, readInteger(process.env.ANTIGRAVITY_API_CONCURRENCY, 6)));
  const timeoutMs = Math.max(configuredApiTimeout(), 45_000);

  let resolvedSource = sourcePaper;
  const additionalSources: SamplePaper[] = [];
  const referenceIds = new Set([...(mockOptions.sourcePaperIds ?? []), ...(mockOptions.examRubric?.sourcePaperIds ?? [])]);
  if (mode === 'mock-paper' && referenceIds.size) {
    // The orchestrator imports this pipeline, so resolve the store only when references need loading.
    const { getPaperById } = await import('./orchestrator');
    for (const id of referenceIds) {
      if (id === resolvedSource?.id) continue;
      const paper = getPaperById(id);
      if (!paper) throw new Error(`未找到参考试卷 ${id}`);
      if (resolvedSource) additionalSources.push(paper);
      else resolvedSource = paper;
    }
  }
  let materialOutline = '';
  let usedFallback = false;
  const markFallback = () => { usedFallback = true; };

  if (mode === 'mock-paper') {
    if (!resolvedSource) {
      if (!sourceFiles?.length && !rawContent?.length) throw new Error('请上传往年真题或选择站内试卷');
      try {
        resolvedSource = await extractAntigravityApiManifest({
          fileName,
          rawContent,
          sourceFiles,
          onProgress: (update) => {
            onProgress({
              ...update,
              percent: Math.min(42, Math.max(14, Math.round(14 + (update.percent / 100) * 28))),
            });
          },
        });
      } catch (error) {
        if (!process.env.QWEN_API_KEY?.trim() || !isUpstreamUnavailableError(error)) {
          throw error;
        }
        console.warn('Antigravity API 提取原卷失败，自动降级至 Qwen 解析原卷:', error instanceof Error ? error.message : error);
        usedFallback = true;
        onProgress({
          status: 'parsing',
          agentRole: 'Ingestion',
          title: '解析原卷结构',
          message: '正在使用备用通道提取原卷试题…',
          percent: 28,
        });
        const docPkg = sourceFiles?.length
          ? await intakeDocuments(fileName, sourceFiles)
          : await intakeDocument(fileName, rawContent);
        const { structuredPaper } = await understandPaperWithLLM(docPkg);
        resolvedSource = structuredPaper;
      }
    } else {
      onProgress({
        status: 'parsing',
        agentRole: 'Ingestion',
        title: '读取参考试卷',
        message: `已加载《${resolvedSource.title}》（${resolvedSource.questions.length} 题）`,
        percent: 25,
        liveActivity: `正在分析《${resolvedSource.title}》题型与考点结构…`,
      });
    }
  } else {
    if (!sourceFiles?.length && !rawContent?.length) throw new Error('请上传学习资料或粘贴文本内容');
    onProgress({
      status: 'parsing',
      agentRole: 'Ingestion',
      title: '读取学习资料',
      message: sourceFiles && sourceFiles.length > 1
        ? `正在提取 ${sourceFiles.length} 份学习资料的知识内容…`
        : `正在提取《${withoutEmoji(fileName)}》的知识内容…`,
      percent: 16,
      liveActivity: '正在解析资料文本与章节结构…',
    });
    const material = await prepareMaterialSources(fileName, rawContent, sourceFiles);
    materialOutline = await extractKnowledgeOutline({
      fileName,
      material,
      concurrency,
      timeoutMs,
      onFallback: markFallback,
      onChunkDone: (done, total) => {
        onProgress({
          status: 'parsing',
          agentRole: 'Ingestion',
          title: '提炼知识大纲',
          message: `已提炼 ${done}/${total} 段资料知识点`,
          percent: 18 + Math.round((done / total) * 22),
          liveActivity: `正在提炼学习资料知识点（${done}/${total}）…`,
        });
      },
    });
  }

  // Stage 1: ExamBlueprint
  const examRubric = mockOptions.examRubric ?? (resolvedSource && additionalSources.length
    ? extractDeterministicRubric([resolvedSource, ...additionalSources]) : undefined);
  const spec = resolveTargetBlueprintSpec(
    mode,
    scale,
    resolvedSource,
    mockOptions.wrongQuestionIds,
    mockOptions.customQuestionCount,
    customSpec,
    examRubric,
  );
  const activeRubric = spec.isWrongReview ? undefined : examRubric;
  const extraReferences = spec.isWrongReview ? [] : additionalSources;
  onProgress({
    status: 'understanding',
    agentRole: 'Blueprint Architect',
    title: '规划命题蓝图',
    message: spec.targetCount
      ? `正在设计 ${spec.targetCount} 题模拟卷结构与考点分布…`
      : (scale === 'material' ? '正在按资料规定规划模拟卷结构与考点分布…' : '正在按自定义标准规划模拟卷结构与考点分布…'),
    percent: 45,
    liveActivity: '正在规划模拟试卷命题蓝图…',
  });

  const blueprintContext: Record<string, unknown> = {
    mode,
    difficulty,
    difficultyGuide: DIFFICULTY_LABELS[difficulty],
    scale,
    scaleGuide: spec.scaleGuide,
    ...(spec.targetCount !== undefined && { targetQuestionCount: spec.targetCount }),
    ...(spec.targetPoints !== undefined && { targetTotalPoints: spec.targetPoints }),
    ...(spec.durationMinutes !== undefined && { targetDurationMinutes: spec.durationMinutes }),
    ...(mockOptions.customQuestionCount !== undefined && { customQuestionCount: mockOptions.customQuestionCount }),
    ...(customSpec && { customSpec }),
    ...(focusNote && { focusNote }),
    ...(activeRubric && { examRubric: activeRubric }),
    ...(extraReferences.length > 0 && {
      additionalSourcePapers: extraReferences.map((paper) => ({
        id: paper.id,
        questionCount: paper.questions.length,
        ...summarizeSourcePaperForBlueprint(paper, paper.questions.slice(0, 8)),
      })),
    }),
    ...(mode === 'mock-material'
      ? { fileName: withoutEmoji(fileName), materialOutline }
      : {
          isWrongReview: spec.isWrongReview,
          sourcePaper: summarizeSourcePaperForBlueprint(resolvedSource!, spec.selectedQuestions),
        }),
  };

  const rawBlueprint = await callMockJson({
    system: buildBlueprintSystemPrompt(mode, Boolean(activeRubric)),
    messages: [{ role: 'user', content: withoutEmoji(JSON.stringify(blueprintContext)) }],
    maxTokens: Math.min(RAISED_MAX_TOKENS, 8192),
    timeoutMs,
    skipAntigravity: usedFallback,
    onFallback: markFallback,
  });

  const fallbackTitle = resolvedSource
    ? extraReferences.length > 0
      ? `${activeRubric?.subject || resolvedSource.title}（多卷考情预测卷）`
      : `${resolvedSource.title}${spec.isWrongReview ? '（错题变式强化卷）' : '（模拟卷）'}`
    : `${withoutEmoji(fileName).replace(/\.[^.]+$/, '')} 模拟试卷`;
  const blueprint = normalizeBlueprint(rawBlueprint, fallbackTitle, difficulty, spec.targetCount);
  if (activeRubric && spec.targetCount !== undefined) blueprint.items = blueprint.items.slice(0, spec.targetCount);
  if (activeRubric && spec.durationMinutes !== undefined) blueprint.durationMinutes = spec.durationMinutes;

  // Stage 2: Parallel generation by blueprint batches
  const batches = groupBlueprintBatches(blueprint.items);
  onProgress({
    status: 'generating',
    agentRole: 'Item Writer',
    title: '并行生成模拟题',
    message: `正在按蓝图生成 ${blueprint.items.length} 道原创模拟题…`,
    percent: 55,
    liveActivity: `正在命制模拟试题（0/${batches.length} 批）…`,
  });

  const sourceById = new Map((resolvedSource?.questions ?? []).map((q) => [q.id, q]));

  async function generateBatch(
    items: BlueprintItem[],
    batchIndex: number,
    suffix = '',
  ): Promise<{ questions: Record<string, unknown>[]; passages?: Record<string, unknown> }> {
    const sourceRefs = items
      .map((item) => item.sourceQuestionId ? sourceById.get(item.sourceQuestionId) : undefined)
      .filter((q): q is Question => Boolean(q))
      .map((q) => ({
        id: q.id,
        question: q.question,
        formula: q.formula,
        options: q.options,
        ...(q.passageId && resolvedSource?.passages?.[q.passageId] ? { passage: resolvedSource.passages[q.passageId] } : {}),
      }));

    const payload = {
      paperTitle: blueprint.title,
      subject: blueprint.subject,
      grade: blueprint.grade,
      difficultyGuide: DIFFICULTY_LABELS[difficulty],
      ...(customSpec && { customSpec }),
      ...(focusNote && { focusNote }),
      items,
      ...(mode === 'mock-material' && materialOutline
        ? { materialReference: materialOutline.slice(0, 6000) }
        : {}),
      ...(sourceRefs.length ? { sourceQuestionsToVary: sourceRefs } : {}),
    };

    try {
      const parsed = await callMockJson({
        system: BATCH_GENERATE_SYSTEM,
        messages: [{ role: 'user', content: withoutEmoji(JSON.stringify(payload)) }],
        maxTokens: RAISED_MAX_TOKENS,
        timeoutMs: Math.max(timeoutMs, 45_000),
        skipAntigravity: usedFallback,
        onFallback: markFallback,
      });

      if (!Array.isArray(parsed.questions) || !parsed.questions.length) {
        throw new Error(`第 ${batchIndex + 1} 批模拟题生成为空`);
      }

      const prefix = `m${batchIndex + 1}${suffix}_`;
      const passages = sanitizePassages(parsed.passages);
      const scopedPassages = passages
        ? Object.fromEntries(Object.entries(passages).map(([key, value]) => [prefix + key, value]))
        : undefined;
      const questions = (parsed.questions as Record<string, unknown>[]).map((q, idx) => {
        const item = items[idx];
        const passageId = typeof q.passageId === 'string' && q.passageId.trim()
          ? prefix + withoutEmoji(q.passageId.trim())
          : undefined;
        const presentation = sanitizePresentation(q.presentation);
        const annotations = sanitizeStudyAnnotations(q.annotations);
        return {
          ...q,
          section: typeof q.section === 'string' && q.section.trim() ? q.section : (item?.section ?? '一、模拟试题'),
          points: typeof q.points === 'number' && q.points > 0 ? q.points : (item?.points ?? 5),
          ...(passageId && scopedPassages?.[passageId] ? { passageId } : {}),
          ...(presentation && { presentation }),
          ...(annotations && { annotations }),
        };
      });
      return { questions, passages: scopedPassages };
    } catch (error) {
      const sharedPassage = Boolean(items[0]?.passageGroup) && items.every((item) => item.passageGroup === items[0]?.passageGroup);
      if (items.length <= 1 || sharedPassage) {
        throw error;
      }
      const mid = Math.ceil(items.length / 2);
      const left = await generateBatch(items.slice(0, mid), batchIndex, `${suffix}_a`);
      const right = await generateBatch(items.slice(mid), batchIndex, `${suffix}_b`);
      const mergedPassages = { ...left.passages, ...right.passages };
      return {
        questions: [...left.questions, ...right.questions],
        ...(Object.keys(mergedPassages).length ? { passages: mergedPassages } : {}),
      };
    }
  }

  const batchResults = await runWorkerPool(
    batches.length,
    concurrency,
    (index) => generateBatch(batches[index], index),
    (completed, total) => onProgress({
      status: 'generating',
      agentRole: 'Item Writer',
      title: '并行生成模拟题',
      message: `已完成 ${completed}/${total} 批出题`,
      percent: 55 + Math.round((completed / total) * 23),
      liveActivity: `已完成 ${completed}/${total} 批模拟试题生成…`,
    }),
  );

  // Stage 3: Merge, deduplicate, anti-copy check, repair, and finalize
  onProgress({
    status: 'verifying',
    agentRole: 'QA Auditor',
    title: '去重校验与质量审计',
    message: '正在核对题目唯一性、公式格式与参考答案…',
    percent: 82,
    liveActivity: '正在执行模拟卷去重、防照抄校验与答案核验…',
  });

  const mergedManifest = mergeAntigravityBatchObjects(
    batchResults.map((batch, index) => ({
      ...(index === 0
        ? {
            title: blueprint.title,
            subject: blueprint.subject,
            grade: blueprint.grade,
            school: blueprint.school || resolvedSource?.school || '通用',
            durationMinutes: blueprint.durationMinutes,
            description: blueprint.description || `${blueprint.subject}模拟试卷`,
          }
        : {}),
      questions: batch.questions,
      ...(batch.passages && { passages: batch.passages }),
    })),
  );

  // Deduplicate internal near-duplicates (>0.85 similarity)
  const uniqueQuestions: Question[] = [];
  for (const question of mergedManifest.questions) {
    const duplicated = uniqueQuestions.some((existing) => jaccardSimilarity(existing.question, question.question) > 0.85);
    if (!duplicated) uniqueQuestions.push(question);
  }

  // For mock-paper, regenerate any item that copied a source question too closely (>0.85)
  const sourceQuestions = [...(resolvedSource?.questions ?? []), ...extraReferences.flatMap((paper) => paper.questions)];
  if (mode === 'mock-paper' && sourceQuestions.length) {
    for (let i = 0; i < uniqueQuestions.length; i++) {
      const current = uniqueQuestions[i];
      const copied = findTooSimilarSource(current.question, sourceQuestions);
      if (!copied) continue;
      try {
        const retried = await callMockJson({
          system: BATCH_GENERATE_SYSTEM,
          messages: [{
            role: 'user',
            content: withoutEmoji(JSON.stringify({
              paperTitle: blueprint.title,
              subject: blueprint.subject,
              grade: blueprint.grade,
              difficultyGuide: DIFFICULTY_LABELS[difficulty],
              antiCopyWarning: `上一版题目与原题过于相似，请彻底更换题干背景、数据或设问方式，不得照抄：${copied.question}`,
              items: [{
                slot: i + 1,
                section: current.section,
                type: current.type,
                points: current.points,
                topic: '原题同考点变式',
                difficulty,
                instruction: '命制全新情境与数值的变式题',
              }],
            })),
          }],
          maxTokens: 4096,
          timeoutMs,
          skipAntigravity: usedFallback,
          onFallback: markFallback,
        });
        if (Array.isArray(retried.questions) && retried.questions[0]) {
          const normalized = mergeAntigravityBatchObjects([{
            title: blueprint.title,
            questions: [{
              ...(retried.questions[0] as Record<string, unknown>),
              section: current.section,
              type: current.type,
              points: current.points,
            }],
          }]);
          const replacement = normalized.questions[0];
          if (replacement && !findTooSimilarSource(replacement.question, sourceQuestions)) {
            const figure = replacement.answerFigure && normalized.figures?.[replacement.answerFigure];
            if (figure) {
              const key = 'fig_ans_retry_q' + current.id;
              (mergedManifest.figures ??= {})[key] = figure;
              replacement.answerFigure = key;
            }
            uniqueQuestions[i] = replacement;
          }
        }
      } catch {
        // Keep the existing question if single-item anti-copy regeneration fails.
      }
    }
  }

  mergedManifest.questions = uniqueQuestions.map((question, index) => ({
    ...question,
    id: index + 1,
  }));
  mergedManifest.totalPoints = mergedManifest.questions.reduce((sum, question) => sum + question.points, 0);

  const unanswered = mergedManifest.questions.filter((q) => !isRealAnswer(q.correctAnswer, q));
  if (unanswered.length) {
    if (isAntigravityApiEngineEnabled() && !usedFallback) {
      await repairMissingAnswers(mergedManifest, unanswered, timeoutMs);
    }
    const stillUnanswered = mergedManifest.questions.filter((q) => !isRealAnswer(q.correctAnswer, q));
    for (const q of stillUnanswered) {
      q.answerUnconfirmed = true;
      q.correctAnswer = '待核对';
    }
  }

  const generationKind: PaperGenerationKind = mode;
  mergedManifest.id = `mock-${randomUUID().slice(0, 12)}`;
  mergedManifest.generationKind = generationKind;
  mergedManifest.difficulty = difficulty;
  if (mockOptions.sourcePaperId) {
    mergedManifest.sourcePaperId = mockOptions.sourcePaperId;
  }
  if (!usedFallback && isAntigravityApiEngineEnabled() && process.env.ANTIGRAVITY_API_DISABLE_BACKGROUND_ENRICH !== '1') {
    mergedManifest.enriching = true;
  } else {
    mergedManifest.enriching = false;
  }

  const outputDir = join(process.cwd(), 'data', 'jobs', jobId, 'output');
  await mkdir(outputDir, { recursive: true });
  return finalizeAntigravityPaper(mergedManifest, outputDir, onProgress);
}
