import { createHash, randomUUID } from 'node:crypto';
import { hasOverlappingEnglishQuestions } from './english-source';
import {
  closeSync,
  constants,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { GenerationJob, JobStatus, MockExamOptions, UploadMode, UploadedSourceFile } from './types';
import { intakeDocument, intakeDocuments } from './document-intake';
import { understandPaperWithLLM } from './paper-understanding';
import { generateStandaloneTestHtml } from '../html-generator';
import { reviewArtifact } from './reviewer';
import {
  isAntigravityApiEngineEnabled,
  isUpstreamUnavailableError,
} from './llm-transport';
import {
  enrichPaperExplanations,
  isAntigravityEnrichmentActive,
} from './paper-enricher';
import { runAntigravityApiPaperPipeline } from './antigravity-api-runner';
import { isAntigravityEngineEnabled, runAntigravityPaperPipeline } from './antigravity-runner';
import { runMockExamPipeline } from './mock-exam-generator';
import { SAMPLE_PAPERS } from '../sample-papers';
import { getScopedDb } from '../db';
import type { SamplePaper } from '../types/paper';

type StoredJob = GenerationJob & { rawContent?: string | Uint8Array; rawText?: string; sourceFiles?: UploadedSourceFile[] };

const processState = globalThis as typeof globalThis & {
  tpaperStores?: {
    jobsStore: Map<string, StoredJob>;
    papers: Map<string, SamplePaper>;
    html: Map<string, string>;
  };
};
const { jobsStore, papers, html } = processState.tpaperStores ??= {
  jobsStore: new Map(),
  papers: new Map(),
  html: new Map(),
};
export const dynamicPapersStore = papers;
export const dynamicHtmlStore = html;
const SAFE_PAPER_ID = /^[a-z0-9][a-z0-9_-]{0,179}$/i;
const backfilledDbs = new Map<string, number>();

function ensureSqliteIndexSynced() {
  const database = getScopedDb();
  const directory = papersDirectory();
  let dirMtime = -1;
  try {
    if (existsSync(directory)) dirMtime = statSync(directory).mtimeMs;
  } catch {}
  if (backfilledDbs.get(database.name) === dirMtime) return database;
  backfilledDbs.set(database.name, dirMtime);

  try {
    const hashMap = readUploadHashIndex(join(directory, '.hash-index.json'));
    const hashByPaperId = new Map<string, string>();
    for (const [h, pid] of Object.entries(hashMap)) {
      if (typeof pid === 'string' && SAFE_PAPER_ID.test(pid)) hashByPaperId.set(pid, h);
    }

    const insertPaper = database.prepare(`
      INSERT OR IGNORE INTO papers_index (
        id, title, subject, grade, school, total_points, duration_minutes,
        question_count, access_tier, owner_id, content_hash, generation_kind,
        source_paper_id, difficulty, has_custom_html, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    if (existsSync(directory)) {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const id = entry.isDirectory() ? entry.name : entry.name.endsWith('.json') ? entry.name.slice(0, -5) : '';
        if (!id || !SAFE_PAPER_ID.test(id)) continue;
        const paper = readPersistedPaper(id);
        if (!paper) continue;
        const target = entry.isDirectory() ? join(directory, id, 'manifest.json') : join(directory, entry.name);
        const mtime = existsSync(target) ? Math.round(statSync(target).mtimeMs) : Date.now();
        insertPaper.run(
          paper.id,
          paper.title,
          paper.subject,
          paper.grade,
          paper.school || (paper.title.includes('南京邮电大学') || /NJUPT/i.test(paper.id) ? '南京邮电大学' : '通用'),
          paper.totalPoints,
          paper.durationMinutes,
          paper.questions.length,
          paper.accessTier || 'free',
          paper.ownerId ?? null,
          hashByPaperId.get(paper.id) ?? null,
          paper.generationKind ?? null,
          paper.sourcePaperId ?? null,
          paper.difficulty ?? null,
          readPersistedCustomHtml(paper.id) ? 1 : 0,
          mtime,
        );
      }
    }

    const jDir = jobsDirectory();
    if (existsSync(jDir)) {
      const insertJob = database.prepare(`
        INSERT OR IGNORE INTO generation_jobs (
          id, owner_id, file_name, status, engine, mode, progress_percent,
          paper_id, error, payload_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const entry of readdirSync(jDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-z0-9_-]{1,80}$/i.test(entry.name)) continue;
        const snapPath = join(jDir, entry.name, 'status.json');
        if (!existsSync(snapPath)) continue;
        try {
          const snap = JSON.parse(readFileSync(snapPath, 'utf8')) as GenerationJob;
          insertJob.run(
            snap.id,
            snap.ownerId ?? null,
            snap.fileName || 'unknown',
            snap.status || 'uploaded',
            snap.engine ?? null,
            snap.mode || 'transcribe',
            Number(snap.progressPercent) || 0,
            snap.paperId ?? null,
            snap.error ?? null,
            JSON.stringify(snap),
            Number(snap.createdAt) || Date.now(),
            Number(snap.updatedAt || snap.createdAt) || Date.now(),
          );
        } catch {}
      }
    }
  } catch (error) {
    console.warn('初始化 SQLite 索引回填失败:', error);
  }
  return database;
}

function upsertPaperIndex(paper: SamplePaper, hasCustomHtml: boolean, contentHash?: string | null) {
  try {
    const database = ensureSqliteIndexSynced();
    const school = paper.school || (paper.title.includes('南京邮电大学') || /NJUPT/i.test(paper.id) ? '南京邮电大学' : '通用');
    database.prepare(`
      INSERT INTO papers_index (
        id, title, subject, grade, school, total_points, duration_minutes,
        question_count, access_tier, owner_id, content_hash, generation_kind,
        source_paper_id, difficulty, has_custom_html, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        subject = excluded.subject,
        grade = excluded.grade,
        school = excluded.school,
        total_points = excluded.total_points,
        duration_minutes = excluded.duration_minutes,
        question_count = excluded.question_count,
        access_tier = excluded.access_tier,
        owner_id = excluded.owner_id,
        content_hash = COALESCE(excluded.content_hash, papers_index.content_hash),
        generation_kind = excluded.generation_kind,
        source_paper_id = excluded.source_paper_id,
        difficulty = excluded.difficulty,
        has_custom_html = excluded.has_custom_html,
        updated_at = excluded.updated_at
    `).run(
      paper.id,
      paper.title,
      paper.subject,
      paper.grade,
      school,
      paper.totalPoints,
      paper.durationMinutes,
      paper.questions.length,
      paper.accessTier || 'free',
      paper.ownerId ?? null,
      contentHash ?? null,
      paper.generationKind ?? null,
      paper.sourcePaperId ?? null,
      paper.difficulty ?? null,
      hasCustomHtml ? 1 : 0,
      Date.now(),
    );
  } catch (error) {
    console.warn('写入 SQLite 试卷索引失败:', error);
  }
}

function setBounded<T>(store: Map<string, T>, id: string, value: T, limit: number) {
  store.set(id, value);
  if (store.size > limit) {
    const oldest = store.keys().next();
    if (!oldest.done) store.delete(oldest.value);
  }
}

function liveEnrichmentStatus(paper: SamplePaper): SamplePaper {
  return paper.enriching && !isAntigravityEnrichmentActive(paper.id) ? { ...paper, enriching: false } : paper;
}

function papersDirectory(): string {
  return join(process.cwd(), 'data', 'papers');
}

function jobsDirectory(): string {
  return join(process.cwd(), 'data', 'jobs');
}

function isValidPaperShape(paper: any, expectedId: string): paper is SamplePaper {
  return Boolean(
    paper &&
      paper.id === expectedId &&
      typeof paper.title === 'string' &&
      typeof paper.subject === 'string' &&
      typeof paper.grade === 'string' &&
      Number.isFinite(paper.totalPoints) &&
      Number.isFinite(paper.durationMinutes) &&
      Array.isArray(paper.questions)
  );
}

function readPersistedPaper(id: string): SamplePaper | undefined {
  // 1. Check directory-based custom paper: data/papers/<id>/manifest.json
  const manifestPath = join(papersDirectory(), id, 'manifest.json');
  if (existsSync(manifestPath)) {
    try {
      const paper = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (isValidPaperShape(paper, id)) return liveEnrichmentStatus(paper);
    } catch {}
  }

  // 2. Fallback to legacy single JSON file: data/papers/<id>.json
  let fd: number | undefined;
  try {
    fd = openSync(join(papersDirectory(), `${id}.json`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const paper = JSON.parse(readFileSync(fd, 'utf8'));
    if (isValidPaperShape(paper, id)) return liveEnrichmentStatus(paper);
  } catch (error) {
    if (error instanceof SyntaxError || ['ENOENT', 'ELOOP', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      return undefined;
    }
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readPersistedCustomHtml(id: string): string | undefined {
  if (!SAFE_PAPER_ID.test(id)) return undefined;
  const htmlPath = join(papersDirectory(), id, 'index.html');
  if (!existsSync(htmlPath)) return undefined;
  try {
    return readFileSync(htmlPath, 'utf8');
  } catch {
    return undefined;
  }
}

function allocateUniquePaperId(baseId: string): string {
  const directory = papersDirectory();
  mkdirSync(directory, { recursive: true });
  const id = SAFE_PAPER_ID.test(baseId) ? baseId : 'paper';
  const uniqueId = `${id.slice(0, 143)}-${randomUUID()}`;
  const candidates =
    Object.hasOwn(SAMPLE_PAPERS, id) ||
    dynamicPapersStore.has(id) ||
    existsSync(join(directory, `${id}.json`)) ||
    existsSync(join(directory, id))
      ? [uniqueId]
      : [id, uniqueId];
  for (const candidate of candidates) {
    if (!existsSync(join(directory, `${candidate}.json`)) && !existsSync(join(directory, candidate))) {
      return candidate;
    }
  }
  return uniqueId;
}

function persistPaper(paper: SamplePaper): SamplePaper {
  const directory = papersDirectory();
  mkdirSync(directory, { recursive: true });
  const id = SAFE_PAPER_ID.test(paper.id) ? paper.id : 'paper';
  const uniqueId = `${id.slice(0, 143)}-${randomUUID()}`;
  const tempPath = join(directory, `.${uniqueId}.tmp`);
  const candidates = Object.hasOwn(SAMPLE_PAPERS, id) || dynamicPapersStore.has(id)
    ? [uniqueId]
    : [id, uniqueId];
  try {
    for (const candidate of candidates) {
      const publishedPaper = { ...paper, id: candidate };
      writeFileSync(tempPath, JSON.stringify(publishedPaper));
      try {
        // Publish a complete JSON file without overwriting a concurrent publication.
        linkSync(tempPath, join(directory, `${candidate}.json`));
        setBounded(dynamicPapersStore, candidate, publishedPaper, 50);
        upsertPaperIndex(publishedPaper, false);
        return publishedPaper;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    throw new Error('无法分配可用的试卷标识');
  } finally {
    try {
      unlinkSync(tempPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

export function publishCustomHtmlPaper(
  paper: SamplePaper,
  html: string,
  auditReport?: Record<string, any>
): SamplePaper {
  const directory = papersDirectory();
  mkdirSync(directory, { recursive: true });
  const candidateId = allocateUniquePaperId(paper.id);
  const publishedPaper: SamplePaper = { ...paper, id: candidateId };

  const targetDir = join(directory, candidateId);
  const stagingDir = join(directory, `.${candidateId}.${randomUUID()}.tmp`);
  mkdirSync(stagingDir, { recursive: true });
  writeFileSync(join(stagingDir, 'index.html'), html, 'utf8');
  writeFileSync(join(stagingDir, 'manifest.json'), JSON.stringify(publishedPaper, null, 2), 'utf8');
  if (auditReport) {
    writeFileSync(join(stagingDir, 'audit.json'), JSON.stringify(auditReport, null, 2), 'utf8');
  }
  renameSync(stagingDir, targetDir);

  setBounded(dynamicPapersStore, candidateId, publishedPaper, 50);
  setBounded(dynamicHtmlStore, candidateId, html, 50);
  upsertPaperIndex(publishedPaper, true);
  return publishedPaper;
}

export function updatePublishedPaper(paperId: string, paper: SamplePaper, html: string): void {
  if (!SAFE_PAPER_ID.test(paperId) || !isValidPaperShape(paper, paperId)) {
    throw new Error('无效的已发布试卷');
  }
  const directory = join(papersDirectory(), paperId);
  const manifestPath = join(directory, 'manifest.json');
  const htmlPath = join(directory, 'index.html');
  // Keep the file replacements, rollback, and cache updates in one synchronous turn.
  const prefix = join(directory, `.${randomUUID()}`);
  const tempManifest = `${prefix}.json.tmp`;
  const tempHtml = `${prefix}.html.tmp`;
  const previousHtml = `${prefix}.html.bak`;
  try {
    writeFileSync(tempManifest, JSON.stringify(paper, null, 2), 'utf8');
    writeFileSync(tempHtml, html, 'utf8');
    linkSync(htmlPath, previousHtml);
    renameSync(tempHtml, htmlPath);
    try {
      renameSync(tempManifest, manifestPath);
    } catch (error) {
      renameSync(previousHtml, htmlPath);
      throw error;
    }
    setBounded(dynamicPapersStore, paperId, paper, 50);
    setBounded(dynamicHtmlStore, paperId, html, 50);
    upsertPaperIndex(paper, true);
  } finally {
    for (const file of [tempManifest, tempHtml, previousHtml]) rmSync(file, { force: true });
  }
}

function readUploadHashIndex(path: string): Record<string, unknown> {
  try {
    const index: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (index && typeof index === 'object' && !Array.isArray(index)) return index as Record<string, unknown>;
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return {};
}

export function lookupUploadedPaper(hash: string): SamplePaper | undefined {
  try {
    const database = ensureSqliteIndexSynced();
    const row = database.prepare<[string], { id: string }>(
      'SELECT id FROM papers_index WHERE content_hash = ? ORDER BY updated_at DESC LIMIT 1',
    ).get(hash);
    const id = row?.id ?? readUploadHashIndex(join(papersDirectory(), '.hash-index.json'))[hash];
    if (typeof id !== 'string' || !SAFE_PAPER_ID.test(id)) return undefined;
    const paper = getPaperById(id);
    if (isValidPaperShape(paper, id) && !hasOverlappingEnglishQuestions(paper)) return paper;
  } catch (error) {
    console.warn('读取试卷上传缓存失败:', error);
  }
}

function recordUploadedPaper(hash: string | undefined, paperId: string): void {
  if (!hash) return;
  try {
    const database = ensureSqliteIndexSynced();
    database.prepare('UPDATE papers_index SET content_hash = NULL WHERE content_hash = ? AND id != ?').run(hash, paperId);
    database.prepare('UPDATE papers_index SET content_hash = ?, updated_at = ? WHERE id = ?').run(hash, Date.now(), paperId);
  } catch (error) {
    console.warn('写入试卷上传缓存失败:', error);
  }
}

function writeJobStatusSnapshot(job: GenerationJob) {
  try {
    const dir = join(jobsDirectory(), job.id);
    mkdirSync(dir, { recursive: true });
    const snapshot = {
      id: job.id,
      ...(job.ownerId ? { ownerId: job.ownerId } : {}),
      fileName: job.fileName,
      status: job.status,
      engine: job.engine,
      mode: job.mode,
      mockOptions: job.mockOptions,
      progressPercent: job.progressPercent,
      liveActivity: job.liveActivity,
      paperId: job.paperId,
      hasCustomHtml: job.hasCustomHtml,
      auditReport: job.auditReport,
      steps: job.steps,
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
    const serialized = JSON.stringify(snapshot, null, 2);
    writeFileSync(join(dir, 'status.json'), serialized, 'utf8');

    const database = ensureSqliteIndexSynced();
    database.prepare(`
      INSERT INTO generation_jobs (
        id, owner_id, file_name, status, engine, mode, progress_percent,
        paper_id, error, payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        owner_id = excluded.owner_id,
        file_name = excluded.file_name,
        status = excluded.status,
        engine = excluded.engine,
        mode = excluded.mode,
        progress_percent = excluded.progress_percent,
        paper_id = excluded.paper_id,
        error = excluded.error,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `).run(
      job.id,
      job.ownerId ?? null,
      job.fileName,
      job.status,
      job.engine ?? null,
      job.mode ?? 'transcribe',
      job.progressPercent,
      job.paperId ?? null,
      job.error ?? null,
      serialized,
      job.createdAt,
      job.updatedAt,
    );
  } catch {}
}

export function getJob(id: string): GenerationJob | undefined {
  const mem = jobsStore.get(id);
  if (mem) return mem;
  if (!/^[a-z0-9_-]{1,80}$/i.test(id)) return undefined;
  try {
    const database = ensureSqliteIndexSynced();
    const row = database.prepare<[string], { payload_json: string }>('SELECT payload_json FROM generation_jobs WHERE id = ?').get(id);
    const raw = row?.payload_json
      ?? (existsSync(join(jobsDirectory(), id, 'status.json'))
        ? readFileSync(join(jobsDirectory(), id, 'status.json'), 'utf8')
        : null);
    if (!raw) return undefined;
    const job = JSON.parse(raw) as GenerationJob;
    if (job.status !== 'ready' && job.status !== 'failed' && Date.now() - (job.updatedAt || job.createdAt) > 90_000) {
      job.status = 'failed';
      job.error = '服务器重启导致任务中断，请重新上传';
      job.updatedAt = Date.now();
      writeJobStatusSnapshot(job);
    }
    return job;
  } catch {
    return undefined;
  }
}

export function getPaperById(id: string): SamplePaper | undefined {
  const cached = dynamicPapersStore.get(id) ?? (Object.hasOwn(SAMPLE_PAPERS, id) ? SAMPLE_PAPERS[id] : undefined);
  if (cached) return liveEnrichmentStatus(cached);
  if (!SAFE_PAPER_ID.test(id)) return undefined;
  const paper = readPersistedPaper(id);
  if (paper) setBounded(dynamicPapersStore, id, paper, 50);
  return paper;
}

export function getPaperHtmlById(id: string): string | undefined {
  const cached = dynamicHtmlStore.get(id);
  if (cached !== undefined) return cached;
  const diskHtml = readPersistedCustomHtml(id);
  if (diskHtml !== undefined) setBounded(dynamicHtmlStore, id, diskHtml, 50);
  return diskHtml;
}

export function hasLegacyCustomPaperHtml(id: string): boolean {
  if (!SAFE_PAPER_ID.test(id)) return false;
  try {
    const audit = JSON.parse(readFileSync(join(papersDirectory(), id, 'audit.json'), 'utf8'));
    // The older browser-audited generator could keep diagrams and passages only in HTML.
    return Object.hasOwn(audit, 'browser');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

function summarizePaper(paper: SamplePaper, isSample: boolean) {
  const { id, title, subject, grade, totalPoints, durationMinutes, questions, generationKind, sourcePaperId, difficulty } = paper;
  return {
    id, title, subject, grade, totalPoints, durationMinutes, questionCount: questions.length, isSample,
    school: paper.school || (title.includes('南京邮电大学') || /NJUPT/i.test(id) ? '南京邮电大学' : '通用'),
    accessTier: paper.accessTier || 'free',
    ...(generationKind && { generationKind }),
    ...(sourcePaperId && { sourcePaperId }),
    ...(difficulty && { difficulty }),
  };
}

export function listAllPapers() {
  const database = ensureSqliteIndexSynced();
  const rows = database.prepare<[], {
    id: string;
    title: string;
    subject: string;
    grade: string;
    school: string;
    totalPoints: number;
    durationMinutes: number;
    questionCount: number;
    accessTier: string;
    generationKind: string | null;
    sourcePaperId: string | null;
    difficulty: string | null;
  }>(`
    SELECT id, title, subject, grade, school, total_points AS totalPoints,
      duration_minutes AS durationMinutes, question_count AS questionCount,
      access_tier AS accessTier, generation_kind AS generationKind,
      source_paper_id AS sourcePaperId, difficulty
    FROM papers_index
    ORDER BY updated_at DESC
  `).all();

  const seenIds = new Set(Object.keys(SAMPLE_PAPERS));
  const diskSummaries = rows
    .filter((row) => !seenIds.has(row.id))
    .map((row) => ({
      id: row.id,
      title: row.title,
      subject: row.subject,
      grade: row.grade,
      totalPoints: row.totalPoints,
      durationMinutes: row.durationMinutes,
      questionCount: row.questionCount,
      isSample: false,
      school: row.school || '通用',
      accessTier: row.accessTier || 'free',
      ...(row.generationKind && { generationKind: row.generationKind as SamplePaper['generationKind'] }),
      ...(row.sourcePaperId && { sourcePaperId: row.sourcePaperId }),
      ...(row.difficulty && { difficulty: row.difficulty as SamplePaper['difficulty'] }),
    }));

  const sampleSummaries = Object.values(SAMPLE_PAPERS).map((paper) => summarizePaper(paper, true));
  return [...diskSummaries, ...sampleSummaries];
}

export function listUserPapers(ownerId: string | null | undefined) {
  if (!ownerId) return [];
  const database = ensureSqliteIndexSynced();
  const rows = database.prepare<[string], {
    id: string;
    title: string;
    subject: string;
    grade: string;
    school: string;
    totalPoints: number;
    durationMinutes: number;
    questionCount: number;
    accessTier: string;
    generationKind: string | null;
    sourcePaperId: string | null;
    difficulty: string | null;
  }>(`
    SELECT id, title, subject, grade, school, total_points AS totalPoints,
      duration_minutes AS durationMinutes, question_count AS questionCount,
      access_tier AS accessTier, generation_kind AS generationKind,
      source_paper_id AS sourcePaperId, difficulty
    FROM papers_index
    WHERE owner_id = ?
    ORDER BY updated_at DESC
  `).all(ownerId);

  return rows
    .filter((row) => !Object.hasOwn(SAMPLE_PAPERS, row.id))
    .map((row) => ({
      id: row.id,
      title: row.title,
      subject: row.subject,
      grade: row.grade,
      totalPoints: row.totalPoints,
      durationMinutes: row.durationMinutes,
      questionCount: row.questionCount,
      isSample: false,
      school: row.school || '通用',
      accessTier: row.accessTier || 'free',
      ...(row.generationKind && { generationKind: row.generationKind as SamplePaper['generationKind'] }),
      ...(row.sourcePaperId && { sourcePaperId: row.sourcePaperId }),
      ...(row.difficulty && { difficulty: row.difficulty as SamplePaper['difficulty'] }),
    }));
}

export function listAdminPapers() {
  const database = ensureSqliteIndexSynced();
  const rows = database.prepare<[], {
    id: string;
    title: string;
    subject: string;
    grade: string;
    school: string;
    totalPoints: number;
    durationMinutes: number;
    questionCount: number;
    accessTier: string;
    ownerId: string | null;
    generationKind: string | null;
    sourcePaperId: string | null;
    difficulty: string | null;
    hasCustomHtml: number;
    updatedAt: number;
  }>(`
    SELECT id, title, subject, grade, school, total_points AS totalPoints,
      duration_minutes AS durationMinutes, question_count AS questionCount,
      access_tier AS accessTier, owner_id AS ownerId,
      generation_kind AS generationKind, source_paper_id AS sourcePaperId,
      difficulty, has_custom_html AS hasCustomHtml,
      updated_at AS updatedAt
    FROM papers_index
    ORDER BY updated_at DESC
  `).all();

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    subject: row.subject,
    grade: row.grade,
    totalPoints: row.totalPoints,
    durationMinutes: row.durationMinutes,
    questionCount: row.questionCount,
    isSample: false,
    school: row.school || '通用',
    accessTier: row.accessTier || 'free',
    ...(row.generationKind && { generationKind: row.generationKind as SamplePaper['generationKind'] }),
    ...(row.sourcePaperId && { sourcePaperId: row.sourcePaperId }),
    ...(row.difficulty && { difficulty: row.difficulty as SamplePaper['difficulty'] }),
    ownerId: row.ownerId ?? null,
    hasCustomHtml: Boolean(row.hasCustomHtml),
    updatedAt: Math.round(row.updatedAt),
  }));
}

export function createAdminPaper(
  input: {
    id?: string;
    title: string;
    subject?: string;
    grade?: string;
    school?: string;
    description?: string;
    durationMinutes?: number;
    totalPoints?: number;
    accessTier?: string;
    questions?: SamplePaper['questions'];
  },
  ownerId: string,
): SamplePaper {
  const title = input.title.trim();
  if (!title) throw new Error('试卷标题不能为空');
  const rawSlug = (input.id || title)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const baseId = rawSlug && SAFE_PAPER_ID.test(rawSlug) ? rawSlug : `paper-${Date.now().toString(36)}`;
  const questions = Array.isArray(input.questions) ? input.questions : [];
  const computedPoints = questions.reduce((sum, q) => sum + (Number.isFinite(q?.points) ? Number(q.points) : 0), 0);
  const paper: SamplePaper = {
    id: baseId,
    ownerId,
    title,
    subject: input.subject?.trim() || '综合',
    grade: input.grade?.trim() || '通用',
    ...(input.school?.trim() ? { school: input.school.trim() } : {}),
    accessTier: input.accessTier?.trim() || 'free',
    durationMinutes: Number.isFinite(input.durationMinutes) && Number(input.durationMinutes) > 0 ? Math.round(Number(input.durationMinutes)) : 90,
    totalPoints: Number.isFinite(input.totalPoints) && Number(input.totalPoints) >= 0 ? Math.round(Number(input.totalPoints)) : computedPoints,
    description: input.description?.trim() || '',
    questions,
  };
  return persistPaper(paper);
}

export function updateAdminPaper(
  paperId: string,
  patch: Partial<Pick<SamplePaper, 'title' | 'subject' | 'grade' | 'school' | 'description' | 'durationMinutes' | 'totalPoints' | 'accessTier' | 'ownerId' | 'questions'>>,
): SamplePaper | null {
  if (!SAFE_PAPER_ID.test(paperId)) return null;
  const existing = readPersistedPaper(paperId);
  if (!existing) return null;

  const updated: SamplePaper = {
    ...existing,
    ...(typeof patch.title === 'string' && patch.title.trim() ? { title: patch.title.trim() } : {}),
    ...(typeof patch.subject === 'string' ? { subject: patch.subject.trim() } : {}),
    ...(typeof patch.grade === 'string' ? { grade: patch.grade.trim() } : {}),
    ...(typeof patch.school === 'string' ? { school: patch.school.trim() || undefined } : {}),
    ...(typeof patch.description === 'string' ? { description: patch.description.trim() } : {}),
    ...(typeof patch.accessTier === 'string' && patch.accessTier.trim() ? { accessTier: patch.accessTier.trim() } : {}),
    ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId?.trim() || undefined } : {}),
    ...(typeof patch.durationMinutes === 'number' && Number.isFinite(patch.durationMinutes) && patch.durationMinutes > 0
      ? { durationMinutes: Math.round(patch.durationMinutes) } : {}),
    ...(typeof patch.totalPoints === 'number' && Number.isFinite(patch.totalPoints) && patch.totalPoints >= 0
      ? { totalPoints: Math.round(patch.totalPoints) } : {}),
    ...(Array.isArray(patch.questions) ? { questions: patch.questions } : {}),
  };

  const manifestPath = join(papersDirectory(), paperId, 'manifest.json');
  const flatPath = join(papersDirectory(), `${paperId}.json`);
  const target = existsSync(manifestPath) ? manifestPath : flatPath;
  const tempPath = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, JSON.stringify(updated, null, 2), 'utf8');
    renameSync(tempPath, target);
  } finally {
    rmSync(tempPath, { force: true });
  }
  setBounded(dynamicPapersStore, paperId, updated, 50);
  upsertPaperIndex(updated, Boolean(readPersistedCustomHtml(paperId)));
  return updated;
}

export function deleteAdminPaper(paperId: string): boolean {
  if (!SAFE_PAPER_ID.test(paperId)) return false;
  const dirPath = join(papersDirectory(), paperId);
  const flatPath = join(papersDirectory(), `${paperId}.json`);
  const existedOnDisk = existsSync(dirPath) || existsSync(flatPath);
  const database = ensureSqliteIndexSynced();
  const existedInDb = database.prepare('DELETE FROM papers_index WHERE id = ?').run(paperId).changes > 0;
  if (!existedOnDisk && !existedInDb) return false;
  rmSync(dirPath, { recursive: true, force: true });
  rmSync(flatPath, { force: true });
  dynamicPapersStore.delete(paperId);
  dynamicHtmlStore.delete(paperId);

  const hashPath = join(papersDirectory(), '.hash-index.json');
  if (existsSync(hashPath)) {
    try {
      const index = readUploadHashIndex(hashPath);
      let changed = false;
      for (const [k, v] of Object.entries(index)) {
        if (v === paperId) {
          delete index[k];
          changed = true;
        }
      }
      if (changed) {
        const tmp = `${hashPath}.${randomUUID()}.tmp`;
        try {
          writeFileSync(tmp, JSON.stringify(index), 'utf8');
          renameSync(tmp, hashPath);
        } finally {
          rmSync(tmp, { force: true });
        }
      }
    } catch {}
  }
  return true;
}

export function listAdminJobs(limit = 100) {
  const database = ensureSqliteIndexSynced();
  const byId = new Map<string, GenerationJob>();
  for (const job of jobsStore.values()) {
    byId.set(job.id, job);
  }
  const rows = database.prepare<[number], {
    id: string;
    ownerId: string | null;
    fileName: string;
    status: string;
    engine: string | null;
    mode: string;
    progressPercent: number;
    paperId: string | null;
    error: string | null;
    createdAt: number;
    updatedAt: number;
  }>(`
    SELECT id, owner_id AS ownerId, file_name AS fileName, status, engine, mode,
      progress_percent AS progressPercent, paper_id AS paperId, error,
      created_at AS createdAt, updated_at AS updatedAt
    FROM generation_jobs
    ORDER BY updated_at DESC
    LIMIT ?
  `).all(Math.max(1, limit));

  const merged = rows.map((row) => {
    const live = byId.get(row.id);
    if (live) {
      return {
        id: live.id,
        ownerId: live.ownerId ?? null,
        fileName: live.fileName,
        status: live.status,
        engine: live.engine ?? null,
        mode: live.mode ?? 'transcribe',
        progressPercent: live.progressPercent,
        paperId: live.paperId ?? null,
        error: live.error ?? null,
        createdAt: live.createdAt,
        updatedAt: live.updatedAt,
      };
    }
    return row;
  });

  const seen = new Set(merged.map((r) => r.id));
  for (const live of byId.values()) {
    if (!seen.has(live.id)) {
      merged.push({
        id: live.id,
        ownerId: live.ownerId ?? null,
        fileName: live.fileName,
        status: live.status,
        engine: live.engine ?? null,
        mode: live.mode ?? 'transcribe',
        progressPercent: live.progressPercent,
        paperId: live.paperId ?? null,
        error: live.error ?? null,
        createdAt: live.createdAt,
        updatedAt: live.updatedAt,
      });
    }
  }

  return merged
    .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))
    .slice(0, Math.max(1, limit));
}

export function deleteAdminJob(jobId: string): boolean {
  if (!/^[a-z0-9_-]{1,80}$/i.test(jobId)) return false;
  const inMem = jobsStore.delete(jobId);
  const database = ensureSqliteIndexSynced();
  const inDb = database.prepare('DELETE FROM generation_jobs WHERE id = ?').run(jobId).changes > 0;
  const dir = join(jobsDirectory(), jobId);
  const onDisk = existsSync(dir);
  if (onDisk) rmSync(dir, { recursive: true, force: true });
  return inMem || inDb || onDisk;
}

function uploadEngine() {
  if (isAntigravityApiEngineEnabled()) return 'antigravity-api';
  return isAntigravityEngineEnabled() ? 'antigravity' : 'qwen';
}

export function createJob(
  fileName: string,
  rawContent?: string | Buffer | Uint8Array,
  request?: string | { force?: boolean; mode?: UploadMode; mockOptions?: MockExamOptions; sourceFiles?: UploadedSourceFile[]; ownerId?: string },
): GenerationJob {
  const requestedPaperId = typeof request === 'string' ? request : undefined;
  const requestObj = typeof request === 'object' ? request : undefined;
  const mode = requestObj?.mode;
  const mockOptions = requestObj?.mockOptions;
  const sourceFiles = requestObj?.sourceFiles;
  const ownerId = requestObj?.ownerId;
  const id = 'job_' + Math.random().toString(36).substring(2, 9);
  const now = Date.now();
  const isMockMode = mode === 'mock-material' || mode === 'mock-paper';
  const job: StoredJob = {
    id,
    ...(ownerId && { ownerId }),
    createdAt: now,
    updatedAt: now,
    status: 'uploaded',
    progressPercent: 0,
    fileName,
    rawContent,
    ...(sourceFiles?.length && { sourceFiles }),
    force: isMockMode ? true : requestObj?.force,
    mode,
    mockOptions,
    engine: requestedPaperId && Object.hasOwn(SAMPLE_PAPERS, requestedPaperId) ? 'sample' : uploadEngine(),
    steps: [
      {
        step: 'uploaded',
        agentRole: 'Ingestion',
        title: isMockMode ? '模拟卷任务已创建' : '文档上传完成',
        message: isMockMode ? `已接收出卷任务: ${fileName}` : `已接收试卷文件: ${fileName}`,
        timestamp: now,
        percent: 10,
      }
    ],
  };
  job.requestedPaperId = requestedPaperId;
  setBounded(jobsStore, id, job, 100);
  writeJobStatusSnapshot(job);
  return job;
}

function updateJobStep(
  job: GenerationJob,
  status: JobStatus,
  title: string,
  message: string,
  percent: number,
  agentRole?: string,
  liveActivity?: string
) {
  const timestamp = Date.now();
  job.status = status;
  job.progressPercent = percent;
  if (liveActivity !== undefined) job.liveActivity = liveActivity;
  job.updatedAt = timestamp;
  const lastStep = job.steps.at(-1);
  if (lastStep?.step === status && lastStep.title === title) {
    lastStep.message = message;
    lastStep.timestamp = timestamp;
    lastStep.percent = percent;
  } else {
    job.steps.push({ step: status, agentRole, title, message, timestamp, percent });
  }
  writeJobStatusSnapshot(job);
}

/**
 * 运行自动闭环流水线：
 * - 样例快速预览：直出内置样例
 * - TPAPER_ENGINE=antigravity-api：通过 Messages API 识别试卷并执行静态质检
 * - 真实上传且开启 TPAPER_ENGINE=antigravity：由服务器 Antigravity (Gemini 4 Hydrogen) 全权端到端处理并经无头 Chromium 质检交付
 * - 其他情况：走 Qwen 分块流水线
 */
async function finalizeDeepEnrichment(
  job: GenerationJob,
  result: { manifest: SamplePaper; html: string },
  shouldEnrich: boolean,
): Promise<{ manifest: SamplePaper; html: string }> {
  const baseManifest: SamplePaper = {
    ...result.manifest,
    enriching: false,
    ...(job.ownerId && { ownerId: job.ownerId }),
  };
  if (!shouldEnrich) {
    return { manifest: baseManifest, html: result.html };
  }
  updateJobStep(
    job,
    'generating',
    '生成深度解析与批注',
    '正在核对答案与撰写分步解析…',
    78,
    'Knowledge & Asset',
    '正在为每道题补全第一性原理分步解析与手写批注',
  );
  const { paper: enrichedPaper, html: enrichedHtml, stats } = await enrichPaperExplanations(
    baseManifest,
    async () => {},
    {
      strict: true,
      onProgress: (completedBatches, totalBatches) => {
        const pct = totalBatches > 0 ? 78 + Math.round((completedBatches / totalBatches) * 16) : 94;
        updateJobStep(
          job,
          'generating',
          '生成深度解析与批注',
          `正在撰写深度解析与批注（已完成 ${completedBatches}/${totalBatches} 批）…`,
          Math.min(94, pct),
          'Knowledge & Asset',
        );
      },
    },
  );
  const maxAllowedFailures = stats.total <= 5 ? 0 : Math.min(2, Math.floor(stats.total * 0.1));
  if (stats.failedIds.length > maxAllowedFailures) {
    throw new Error(`深度解析质量校验未通过：第 ${stats.failedIds.join('、')} 题解析不完整，请重试`);
  }
  return {
    manifest: { ...enrichedPaper, enriching: false, ...(job.ownerId && { ownerId: job.ownerId }) },
    html: enrichedHtml,
  };
}

export async function runGenerationPipeline(jobId: string): Promise<GenerationJob> {
  const job = jobsStore.get(jobId);
  if (!job) {
    throw new Error(`Job ${jobId} not found`);
  }

  // Keep disk readers informed during queue waits and long stages without progress updates.
  const snapshotHeartbeat = setInterval(() => {
    if (Date.now() - job.updatedAt < 30_000) return;
    job.updatedAt = Date.now();
    writeJobStatusSnapshot(job);
  }, 30_000);

  try {
    const { rawContent, rawText } = job;
    const content = rawContent || rawText;
    const isSampleRequest = !!(job.requestedPaperId && Object.hasOwn(SAMPLE_PAPERS, job.requestedPaperId));
    const isMockMode = job.mode === 'mock-material' || job.mode === 'mock-paper';

    const engine = isSampleRequest ? 'sample' : uploadEngine();
    job.engine = engine;
    const ownedHash = (hash: string) => job.ownerId ? `${job.ownerId}:${hash}` : hash;
    const contentHash = (() => {
      if (isSampleRequest || isMockMode) return undefined;
      let baseHash: string | undefined;
      if (job.sourceFiles?.length) {
        const hash = createHash('sha256');
        for (const file of job.sourceFiles) {
          hash.update(file.fileName);
          hash.update('\0');
          hash.update(file.content);
        }
        baseHash = hash.digest('hex');
      } else if (content?.length) {
        baseHash = createHash('sha256').update(content).digest('hex');
      }
      if (!baseHash) return undefined;
      return ownedHash(baseHash);
    })();
    if (!isMockMode && !job.force && contentHash) {
      let cachedPaper = lookupUploadedPaper(contentHash);
      if (!cachedPaper && job.sourceFiles?.length === 1 && content?.length) {
        // Earlier single-file chunk uploads were indexed by content alone.
        cachedPaper = lookupUploadedPaper(ownedHash(createHash('sha256').update(content).digest('hex')));
      }
      if (cachedPaper) {
        job.paperId = cachedPaper.id;
        job.hasCustomHtml = getPaperHtmlById(cachedPaper.id) !== undefined;
        updateJobStep(job, 'ready', '已找到已发布试卷', `《${cachedPaper.title}》可直接作答！`, 100, 'Delivery');
        return job;
      }
    }

    if (isMockMode) {
      const mockOptions: MockExamOptions = job.mockOptions ?? { mode: job.mode as 'mock-material' | 'mock-paper' };
      const sourcePaper = mockOptions.sourcePaperId
        ? (getPaperById(mockOptions.sourcePaperId) || SAMPLE_PAPERS[mockOptions.sourcePaperId])
        : undefined;
      if (mockOptions.sourcePaperId && !sourcePaper) {
        throw new Error(`未找到参考试卷 ${mockOptions.sourcePaperId}`);
      }
      const result = await runMockExamPipeline({
        jobId: job.id,
        fileName: job.fileName,
        rawContent: content,
        sourceFiles: job.sourceFiles,
        sourcePaper,
        mockOptions,
        onProgress: (update) => {
          updateJobStep(
            job,
            update.status,
            update.title,
            update.message,
            update.percent,
            update.agentRole,
            update.liveActivity
          );
        },
      });
      const shouldEnrich = Boolean(result.manifest.enriching)
        && isAntigravityApiEngineEnabled()
        && process.env.ANTIGRAVITY_API_DISABLE_BACKGROUND_ENRICH !== '1';
      const finalized = await finalizeDeepEnrichment(job, result, shouldEnrich);
      const publishedPaper = publishCustomHtmlPaper(finalized.manifest, finalized.html, result.auditReport);
      job.paperId = publishedPaper.id;
      job.hasCustomHtml = true;
      job.auditReport = result.auditReport;
      job.brief = {
        title: publishedPaper.title,
        subject: publishedPaper.subject,
        grade: publishedPaper.grade,
        estimatedDuration: publishedPaper.durationMinutes,
        totalPoints: publishedPaper.totalPoints,
        totalQuestions: publishedPaper.questions.length,
        sections: [{ sectionTitle: '全卷试题', questionRange: `Q1-Q${publishedPaper.questions.length}`, type: '综合题型', points: publishedPaper.totalPoints }],
        hasMathFormulas: true,
        hasImages: false,
        specialNotes: ['模拟试卷已生成', '已通过静态质检'],
      };
      updateJobStep(
        job,
        'ready',
        '模拟试卷已发布',
        `《${publishedPaper.title}》已生成并上线，可直接作答！`,
        100,
        'Delivery',
        '模拟试卷已完成交付与质检'
      );
      return job;
    }

    if (engine === 'antigravity-api' || engine === 'antigravity') {
      const isApiEngine = engine === 'antigravity-api';
      try {
        const runPaperPipeline = isApiEngine ? runAntigravityApiPaperPipeline : runAntigravityPaperPipeline;
        const result = await runPaperPipeline({
          jobId: job.id,
          fileName: job.fileName,
          rawContent: content,
          ...(isApiEngine && job.sourceFiles?.length ? { sourceFiles: job.sourceFiles } : {}),
          onProgress: (update) => {
            updateJobStep(
              job,
              update.status,
              update.title,
              update.message,
              update.percent,
              update.agentRole,
              update.liveActivity
            );
          },
        });

        const shouldEnrich = isApiEngine && process.env.ANTIGRAVITY_API_DISABLE_BACKGROUND_ENRICH !== '1';
        const finalized = await finalizeDeepEnrichment(job, result, shouldEnrich);
        const publishedPaper = publishCustomHtmlPaper(finalized.manifest, finalized.html, result.auditReport);
        recordUploadedPaper(contentHash, publishedPaper.id);
        job.paperId = publishedPaper.id;
        job.hasCustomHtml = true;
        job.auditReport = result.auditReport;
        job.brief = {
          title: publishedPaper.title,
          subject: publishedPaper.subject,
          grade: publishedPaper.grade,
          estimatedDuration: publishedPaper.durationMinutes,
          totalPoints: publishedPaper.totalPoints,
          totalQuestions: publishedPaper.questions.length,
          sections: [{ sectionTitle: '全卷试题', questionRange: `Q1-Q${publishedPaper.questions.length}`, type: '综合题型', points: publishedPaper.totalPoints }],
          hasMathFormulas: true,
          hasImages: false,
          specialNotes: isApiEngine
            ? ['由 Antigravity API 生成', '已通过静态质检']
            : ['由 Antigravity Gemini 4 Hydrogen 全自动生成', '已通过 Chromium 双视口质检'],
        };
        updateJobStep(
          job,
          'ready',
          '交互式试卷已发布',
          `《${publishedPaper.title}》已通过质检并上线，可直接作答！`,
          100,
          'Delivery',
          isApiEngine ? '已完成交付与静态质检' : '已完成交付与双视口质检'
        );
        return job;
      } catch (error) {
        if (!isApiEngine || !process.env.QWEN_API_KEY?.trim() || !isUpstreamUnavailableError(error)) {
          throw error;
        }
        console.warn('Antigravity API 主通道不可用，自动降级至 Qwen 解析流水线:', error instanceof Error ? error.message : error);
      }
    }

    updateJobStep(job, 'parsing', '解析原始文档', '正在提取题目文本、公式与页面图像…', 25, 'Ingestion');
    const docPkg = job.sourceFiles?.length
      ? await intakeDocuments(job.fileName, job.sourceFiles)
      : await intakeDocument(job.fileName, content);

    updateJobStep(job, 'understanding', '理解试卷内容', '正在整理题目、LaTeX 公式与分步解析…', 50, 'Knowledge & Asset');
    const { brief, structuredPaper } = await understandPaperWithLLM(docPkg, job.requestedPaperId);
    job.brief = brief;

    updateJobStep(job, 'generating', '生成独立 HTML', '正在生成试卷样式、公式、评分与解析交互…', 85, 'HTML Generator');
    const html = generateStandaloneTestHtml(structuredPaper);

    updateJobStep(job, 'verifying', '审核生成产物', '正在核对题量、公式、答题交互和视觉规范…', 94, 'QA Auditor');
    const review = await reviewArtifact(html, brief);

    if (!review.passed) {
      throw new Error(`试卷未通过质检：${review.issues.join('；')}`);
    }

    const scopedStructuredPaper = job.ownerId ? { ...structuredPaper, ownerId: job.ownerId } : structuredPaper;
    const publishedPaper = Object.hasOwn(SAMPLE_PAPERS, scopedStructuredPaper.id) && SAMPLE_PAPERS[scopedStructuredPaper.id] === scopedStructuredPaper
      ? scopedStructuredPaper
      : persistPaper(scopedStructuredPaper);
    recordUploadedPaper(contentHash, publishedPaper.id);
    job.paperId = publishedPaper.id;
    job.hasCustomHtml = false;
    updateJobStep(job, 'ready', '交互式试卷已生成', `试卷《${publishedPaper.title}》已成功发布，可直接作答！`, 100, 'Delivery');

    return job;
  } catch (err) {
    const message = err instanceof Error ? err.message : '生成流水线执行失败';
    job.error = message;
    updateJobStep(job, 'failed', '生成试卷失败', message, job.progressPercent, job.steps.at(-1)?.agentRole);
    return job;
  } finally {
    clearInterval(snapshotHeartbeat);
    delete job.rawContent;
    delete job.rawText;
    delete job.sourceFiles;
    delete job.htmlArtifact;
  }
}
