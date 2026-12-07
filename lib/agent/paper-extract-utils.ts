import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { withoutEmoji } from '../emoji';
import { generateStandaloneTestHtml } from '../html-generator';
import type { PaperPassage, Question, SamplePaper } from '../types/paper';
import {
  cleanPassageReference,
  formatExplanationParagraphs,
  repairJsonLatexEscapes,
  sanitizeLatexString,
  sanitizePaperFigures,
  sanitizePassageHighlights,
  sanitizePassages,
  sanitizePresentation,
  sanitizeStudyAnnotations,
  wrapBareLatexAnswer,
} from './latex-sanitize';
import { reviewArtifact } from './reviewer';
import type { JobStatus, PaperBrief } from './types';

export interface AgyProgressUpdate {
  status: JobStatus;
  agentRole: string;
  title: string;
  message: string;
  percent: number;
  liveActivity?: string;
}

export interface AntigravityRunResult {
  manifest: SamplePaper;
  html: string;
  auditReport: Awaited<ReturnType<typeof reviewArtifact>>;
}

export function spawnAsync(cmd: string, args: string[], { cwd, timeout }: { cwd: string; timeout: number }) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const detached = process.platform !== 'win32';
    const child = spawn(cmd, args, { cwd, detached, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });

    const timer = setTimeout(() => {
      try {
        if (detached && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {}
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ status: null, stdout: '', stderr: `${cmd} 超时 (${timeout}ms)` });
    }, timeout);

    child.once('error', (error) => {
      clearTimeout(timer);
      resolve({ status: null, stdout: '', stderr: error.message });
    });
    child.once('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

export async function renderAntigravityPdfPages(inputPath: string, pagesDir: string, cwd: string, totalPages?: number): Promise<string[]> {
  const gsBin = existsSync('/usr/bin/gs') ? '/usr/bin/gs' : 'gs';
  const lastPage = Math.min(totalPages || 32, 32);
  const mid = Math.ceil(lastPage / 2);
  const ranges = lastPage > 10 && totalPages
    ? [[1, mid, 'page-1-'], [mid + 1, lastPage, 'page-2-']] as const
    : [[1, lastPage, 'page-']] as const;
  const results = await Promise.all(ranges.map(([first, last, prefix]) => spawnAsync(
    gsBin,
    ['-dNOPAUSE', '-dBATCH', '-sDEVICE=jpeg', '-dJPEGQ=80', '-r120', `-dFirstPage=${first}`, `-dLastPage=${last}`, `-sOutputFile=${join(pagesDir, `${prefix}%02d.jpg`)}`, inputPath],
    { cwd, timeout: 45000 },
  )));
  const failure = results.find((result) => result.status !== 0);
  if (failure) throw new Error(`Ghostscript 页面渲染失败：${failure.stderr.trim().slice(-500)}`);
  return readdirSync(pagesDir)
    .filter((name) => ranges.some(([, , prefix]) => name.startsWith(prefix) && /^\d{2}\.jpg$/.test(name.slice(prefix.length))))
    .sort()
    .map((name) => join(pagesDir, name));
}

export async function extractAntigravityDocxText(inputPath: string, outTxt: string, cwd: string): Promise<void> {
  const result = await spawnAsync(
    'python3',
    [
      '-c',
      `import sys,zipfile,xml.etree.ElementTree as ET
with zipfile.ZipFile(sys.argv[1]) as z:
  root=ET.fromstring(z.read('word/document.xml'))
lines=[''.join(p.itertext()) for p in root.iter() if p.tag.endswith('}p')]
open(sys.argv[2],'w',encoding='utf-8').write('\\n'.join(l for l in lines if l.strip()))`,
      inputPath,
      outTxt,
    ],
    { cwd, timeout: 15000 },
  );
  if (result.status !== 0 || !existsSync(outTxt)) throw new Error('无法提取 DOCX 文档文本');
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? withoutEmoji(value).trim() : '';
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

function readAntigravityManifest(outManifest: string) {
  const name = basename(outManifest);
  if (!existsSync(outManifest)) {
    throw new Error(`Antigravity 未生成 output/${name}`);
  }

  const raw = readFileSync(outManifest, 'utf8');
  try {
    return JSON.parse(repairJsonLatexEscapes(raw));
  } catch {
    throw new Error(`Antigravity 的 ${name} 不是有效的 JSON`);
  }
}

export function loadAntigravityManifest(outManifest: string): SamplePaper {
  return normalizeAntigravityPaper(readAntigravityManifest(outManifest));
}

export function normalizeAntigravityAnswer(
  value: unknown,
  { type, options }: Pick<Question, 'type' | 'options'>,
): Question['correctAnswer'] {
  const isChoice = type === 'single-choice' || type === 'multiple-choice';
  const hasKey = (answer: string) => options?.some(({ key }) => key === answer);
  const cleanAnswer = (part: unknown) => {
    const answer = typeof part === 'number' ? String(part)
      : typeof part === 'string' ? cleanText(sanitizeLatexString(part)) : '';
    if (!isChoice) return wrapBareLatexAnswer(answer);
    const key = answer.toUpperCase();
    return hasKey(key) ? key : key.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '');
  };

  if (Array.isArray(value)) return value.map(cleanAnswer).filter(Boolean);
  const answer = cleanAnswer(value);
  if (type === 'multiple-choice' && typeof value === 'string' && !hasKey(answer)) {
    const parts = answer.split(/[\s,，、]+/u).map(cleanAnswer);
    const keys = parts.length > 1 ? parts : Array.from(answer);
    if (keys.length > 1 && keys.every(hasKey)) return keys;
  }
  return answer;
}

export function normalizeAntigravityPaper(parsed: any): SamplePaper {
  const title = cleanText(parsed?.title);
  if (!title) throw new Error('Antigravity 的 manifest.json 缺少有效标题');
  if (!Array.isArray(parsed.questions)) throw new Error('Antigravity 的 manifest.json 缺少 questions 数组');
  if (!parsed.questions.length) throw new Error('Antigravity 的 manifest.json 包含 0 道题');

  const cleanMath = (value: unknown) => typeof value === 'string' ? cleanText(sanitizeLatexString(value)) : '';
  const questions: Question[] = [];
  let figures = sanitizePaperFigures(parsed.figures);
  for (const rawEntry of parsed.questions as unknown[]) {
    const entry = (rawEntry && typeof rawEntry === 'object' ? rawEntry : {}) as Record<string, unknown>;
    const id = questions.length + 1;
    const question = cleanMath(entry?.question);
    if (!question) continue;

    const rawType = cleanText(entry.type).toLowerCase().replace(/[\s_]+/g, '-');
    const explicitNonChoice = rawType === 'fill-blank' || rawType === 'long-answer';

    let options: Question['options'] | undefined;
    if (!explicitNonChoice && Array.isArray(entry.options) && entry.options.length) {
      const keys = new Set<string>();
      const seenTexts = new Set<string>();
      const normalizedOptions: NonNullable<Question['options']> = [];
      for (let optionIndex = 0; optionIndex < entry.options.length; optionIndex++) {
        const option = entry.options[optionIndex] as string | { key?: unknown; text?: unknown; textZh?: unknown } | null | undefined;
        const rawText = cleanMath(typeof option === 'string' ? option : option?.text);
        const labeled = typeof option === 'string' ? rawText.match(/^([A-Z])[.、:：)）]\s*([\s\S]*)$/i) : null;
        const defaultKey = optionIndex < 26 ? String.fromCharCode(65 + optionIndex) : String(normalizedOptions.length + 1);
        let key = (labeled?.[1] || cleanText(typeof option === 'object' && option ? option.key : '') || defaultKey).toUpperCase();
        const text = (labeled?.[2] ?? rawText).trim();
        if (!text) continue;
        if (keys.has(key)) {
          if (seenTexts.has(text)) continue;
          let fallbackKey = '';
          for (let code = 65; code <= 90; code++) {
            const candidate = String.fromCharCode(code);
            if (!keys.has(candidate)) {
              fallbackKey = candidate;
              break;
            }
          }
          if (!fallbackKey) {
            let num = normalizedOptions.length + 1;
            while (keys.has(String(num))) num++;
            fallbackKey = String(num);
          }
          key = fallbackKey;
        }
        keys.add(key);
        seenTexts.add(text);
        const textZh = typeof option === 'object' && option ? cleanMath(option.textZh) : '';
        normalizedOptions.push(textZh ? { key, text, textZh } : { key, text });
      }
      if (normalizedOptions.length) options = normalizedOptions;
    }

    let type: Question['type'];
    switch (rawType) {
      case 'single-choice':
      case 'multiple-choice':
      case 'fill-blank':
      case 'long-answer':
        type = rawType;
        break;
      default:
        type = options && options.length >= 2
          ? (Array.isArray(entry.correctAnswer) && entry.correctAnswer.length > 1 ? 'multiple-choice' : 'single-choice')
          : /_{2,}|＿{2,}/.test(question) ? 'fill-blank' : 'long-answer';
    }
    if ((type === 'single-choice' || type === 'multiple-choice') && (!options || options.length < 2)) {
      type = /_{2,}|＿{2,}/.test(question) ? 'fill-blank' : 'long-answer';
      options = undefined;
    }

    const correctAnswer = normalizeAntigravityAnswer(entry.correctAnswer, { type, options });
    const rawFormula = cleanText(entry.formula).replace(/^\$\$([\s\S]*)\$\$$|^\$([^$][\s\S]*)\$$/, '$1$2').trim();
    const formula = sanitizeLatexString('$$' + rawFormula + '$$').slice(2, -2);
    const stemFigure = cleanText(entry.stemFigure);
    let answerFigure = cleanText(entry.answerFigure);
    if (entry.answerFigure && typeof entry.answerFigure === 'object') {
      let key = 'fig_ans_q' + id;
      while (figures && Object.hasOwn(figures, key)) key += '_';
      const inlineFigure = sanitizePaperFigures({ [key]: entry.answerFigure })?.[key];
      if (inlineFigure) {
        figures ??= {};
        figures[key] = inlineFigure;
        answerFigure = key;
      }
    }
    const passageId = cleanText(entry.passageId);
    const sourceNumber = cleanText(entry.sourceNumber);
    const questionZh = cleanMath(entry.questionZh);
    const passageHighlights = sanitizePassageHighlights(entry.passageHighlights);
    const presentation = sanitizePresentation(entry.presentation, { options, passageId });
    const annotations = sanitizeStudyAnnotations(entry.annotations);
    const codeEntry = entry.code as { lang?: unknown; body?: unknown } | undefined;
    const codeLang = cleanText(codeEntry?.lang);
    const code = typeof codeEntry === 'string' ? withoutEmoji(codeEntry)
      : typeof codeEntry?.body === 'string' ? { body: withoutEmoji(codeEntry.body), ...(codeLang && { lang: codeLang }) } : undefined;
    questions.push({
      id,
      ...(sourceNumber && { sourceNumber }),
      section: cleanText(entry.section) || '全卷试题',
      type,
      question: cleanPassageReference(question, passageId),
      ...(code && { code }),
      ...(questionZh && { questionZh }),
      formula: formula || undefined,
      ...(stemFigure && { stemFigure }),
      ...(answerFigure && { answerFigure }),
      ...(passageId && { passageId }),
      ...(passageHighlights && { passageHighlights }),
      ...(presentation && { presentation }),
      ...(annotations && { annotations }),
      options,
      correctAnswer,
      ...(typeof entry.answerUnconfirmed === 'boolean' && { answerUnconfirmed: entry.answerUnconfirmed }),
      points: finiteNumber(entry.points) ?? 0,
      explanation: formatExplanationParagraphs(cleanMath(entry.explanation)),
    });
  }
  if (!questions.length) throw new Error('Antigravity 的 manifest.json 第 1 题缺少有效题干');

  const id = cleanText(parsed.id).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z0-9]+|[-_]+$/g, '');
  const passages = sanitizePassages(parsed.passages);
  const totalPoints = questions.reduce((sum, question) => sum + question.points, 0);
  const generationKind = parsed.generationKind === 'transcribed' || parsed.generationKind === 'mock-material' || parsed.generationKind === 'mock-paper'
    ? parsed.generationKind : undefined;
  const sourcePaperId = cleanText(parsed.sourcePaperId) || undefined;
  const difficulty = parsed.difficulty === 'easy' || parsed.difficulty === 'standard' || parsed.difficulty === 'hard'
    ? parsed.difficulty : undefined;
  return {
    id: id || 'agy-' + createHash('sha256').update(JSON.stringify({ title, questions, passages })).digest('hex').slice(0, 16),
    title,
    subject: cleanText(parsed.subject) || '综合学科',
    grade: cleanText(parsed.grade) || '通用',
    school: cleanText(parsed.school) || undefined,
    ...(generationKind && { generationKind }),
    ...(sourcePaperId && { sourcePaperId }),
    ...(difficulty && { difficulty }),
    durationMinutes: finiteNumber(parsed.durationMinutes) || 90,
    totalPoints: finiteNumber(parsed.totalPoints) ?? totalPoints,
    description: cleanText(parsed.description),
    questions,
    ...(figures && { figures }),
    ...(passages && { passages }),
    ...(typeof parsed.enriching === 'boolean' && { enriching: parsed.enriching }),
  };
}

export function mergeAntigravityBatchManifests(batchPaths: readonly string[]): SamplePaper {
  return mergeAntigravityBatchObjects((function* () {
    for (const path of batchPaths) yield readAntigravityManifest(path);
  })(), batchPaths.map((path) => basename(path)));
}

function extractBatchQuestions(batch: Record<string, unknown> | undefined): Record<string, unknown>[] | undefined {
  if (!batch || typeof batch !== 'object') return undefined;
  if (Array.isArray(batch.questions)) return batch.questions as Record<string, unknown>[];
  if (Array.isArray(batch.items)) return batch.items as Record<string, unknown>[];
  if (Array.isArray(batch.problems)) return batch.problems as Record<string, unknown>[];
  const nested = (batch.data as Record<string, unknown> | undefined)?.questions;
  if (Array.isArray(nested)) return nested as Record<string, unknown>[];
  const hasPassages = Boolean(sanitizePassages(batch.passages));
  const hasAnswerKey = Array.isArray(batch.answerKey) && batch.answerKey.length > 0;
  if (hasPassages || hasAnswerKey) return [];
  return undefined;
}

function hasAnswerText(value: unknown): boolean {
  const parts = Array.isArray(value) ? value : [value];
  return parts.length > 0 && parts.every((part) => {
    const answer = typeof part === 'number' && Number.isFinite(part) ? String(part) : cleanText(part);
    return answer && !/^(?:(?:略|见解析|无)[。.!！]*|待核对(?:（原卷缺依据）)?)$/.test(answer);
  });
}

export function mergeAntigravityBatchObjects(parsedBatches: Iterable<unknown>, batchNames?: readonly string[]): SamplePaper {
  const merged: Record<string, unknown> = {};
  const questions: Record<string, unknown>[] = [];
  const answerKey = new Map<string, { answer: unknown; explanation?: unknown; official?: boolean }>();
  let figures: Record<string, unknown> | undefined;
  const passages = new Map<string, PaperPassage | string>();
  const contentLength = (passage: PaperPassage | string) => (typeof passage === 'string' ? passage : passage.content).length;
  let index = 0;
  for (const parsed of parsedBatches) {
    const batch = parsed as Record<string, unknown> | undefined;
    const name = batchNames?.[index] ?? `第 ${index + 1} 批`;
    index += 1;
    const batchQuestions = extractBatchQuestions(batch);
    if (!batchQuestions) {
      throw new Error(`Antigravity 的 ${name} 缺少 questions 数组`);
    }
    const batchObj = batch!;
    for (const field of ['id', 'title', 'subject', 'grade', 'school', 'description']) {
      if (merged[field] === undefined) merged[field] = cleanText(batchObj[field]) || undefined;
    }
    merged.durationMinutes ??= finiteNumber(batchObj.durationMinutes) || undefined;
    merged.totalPoints ??= finiteNumber(batchObj.totalPoints);
    if (batchObj.figures && typeof batchObj.figures === 'object' && !Array.isArray(batchObj.figures)) {
      figures = { ...figures, ...batchObj.figures };
    }
    for (const [id, passage] of Object.entries(sanitizePassages(batchObj.passages) ?? {})) {
      const previous = passages.get(id);
      if (!previous || contentLength(passage) > contentLength(previous)) passages.set(id, passage);
    }
    if (Array.isArray(batchObj.answerKey)) {
      for (const entry of batchObj.answerKey) {
        const number = cleanText(entry?.number);
        if (number && hasAnswerText(entry.answer)) answerKey.set(number, entry);
      }
    }
    questions.push(...batchQuestions);
  }
  const paper = normalizeAntigravityPaper({ ...merged, questions, figures, passages: Object.fromEntries(passages) });
  for (const question of paper.questions) {
    const entry = question.sourceNumber && answerKey.get(question.sourceNumber);
    if (!entry) continue;
    const isChoice = question.type === 'single-choice' || question.type === 'multiple-choice';
    const answer = normalizeAntigravityAnswer(entry.answer, question);
    if (!hasAnswerText(answer)) continue;
    if (isChoice) {
      const keys = Array.isArray(answer) ? answer : [answer];
      if ((question.type === 'single-choice' && keys.length !== 1)
        || !keys.every((key) => question.options?.some((option) => option.key === key))) continue;
    } else if (!entry.official && !question.answerUnconfirmed && hasAnswerText(question.correctAnswer)) {
      continue;
    }
    const sameAnswer = JSON.stringify(answer) === JSON.stringify(question.correctAnswer);
    question.correctAnswer = answer;
    question.answerFromSource = true;
    delete question.answerUnconfirmed;
    const explanation = formatExplanationParagraphs(cleanText(sanitizeLatexString(cleanText(entry.explanation))));
    if (explanation || !sameAnswer) {
      question.explanation = explanation || '参考答案：' + (Array.isArray(answer) ? answer.join('、') : answer);
    }
  }
  return paper;
}

export async function finalizeAntigravityPaper(
  manifest: SamplePaper,
  outputDir: string,
  onProgress: (update: AgyProgressUpdate) => void,
): Promise<AntigravityRunResult> {
  writeFileSync(join(outputDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  onProgress({
    status: 'generating',
    agentRole: 'UX Engineer',
    title: '渲染交互试卷',
    message: `正在用固定模板渲染 ${manifest.questions.length} 道题…`,
    percent: 82,
  });
  const html = generateStandaloneTestHtml(manifest);
  writeFileSync(join(outputDir, 'index.html'), html, 'utf8');

  onProgress({
    status: 'verifying',
    agentRole: 'QA Auditor',
    title: '快速静态质检',
    message: '正在核验题量、公式与交互结构…',
    percent: 96,
  });

  const auditReport = await reviewAntigravityPaper(html, manifest);
  return { manifest, html, auditReport };
}

export async function reviewAntigravityPaper(html: string, manifest: SamplePaper) {
  const brief: PaperBrief = {
    title: manifest.title,
    subject: manifest.subject,
    grade: manifest.grade,
    estimatedDuration: manifest.durationMinutes,
    totalPoints: manifest.totalPoints,
    totalQuestions: manifest.questions.length,
    sections: [],
    hasMathFormulas: manifest.questions.some((question) => Boolean(question.formula) || /\$/.test(question.question)),
    hasImages: false,
    specialNotes: [],
  };
  const auditReport = await reviewArtifact(html, brief);
  if (!auditReport.passed) {
    throw new Error(`产物未通过质检：${auditReport.issues.join('；')}`);
  }
  return auditReport;
}
