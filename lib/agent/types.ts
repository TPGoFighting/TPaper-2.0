import type { MockDifficulty, MockScale } from '../types/paper';

export type JobStatus =
  | 'uploaded'
  | 'parsing'
  | 'understanding'
  | 'designing'
  | 'generating'
  | 'verifying'
  | 'repairing'
  | 'ready'
  | 'failed';

export type UploadMode = 'transcribe' | 'mock-material' | 'mock-paper';

export interface UploadedSourceFile {
  fileName: string;
  content: string | Buffer | Uint8Array;
  mimeType?: string;
}

export type RubricQuestionType = 'single-choice' | 'multiple-choice' | 'fill-blank' | 'long-answer';

export interface ExamRubricTypeItem {
  type: RubricQuestionType;
  count: number;
  pointsEach: number;
  weightPercent: number;
}

export interface ExamRubricSectionItem {
  title: string;
  weightPercent: number;
  sampleTopics: string[];
}

export interface ExamRubric {
  sourcePaperIds: string[];
  sourceTitles: string[];
  subject: string;
  grade: string;
  questionCount: number;
  totalPoints: number;
  durationMinutes: number;
  typeMix: ExamRubricTypeItem[];
  sectionWeights: ExamRubricSectionItem[];
  difficultyMix: { easy: number; medium: number; hard: number };
  styleNotes: string[];
  note?: string;
}

export interface MockExamOptions {
  mode: 'mock-material' | 'mock-paper';
  difficulty?: MockDifficulty;
  scale?: MockScale;
  customQuestionCount?: number;
  customSpec?: string;
  focusNote?: string;
  sourcePaperId?: string;
  sourcePaperIds?: string[];
  examRubric?: ExamRubric;
  wrongQuestionIds?: number[];
}

export interface DocumentPage {
  pageNumber: number;
  text: string;
  imageUrl?: string;
}

export interface DocumentPackage {
  filename: string;
  sourceType: 'pdf' | 'docx' | 'image' | 'text';
  fileSizeBytes: number;
  extractedText: string;
  pages: DocumentPage[];
  metadata: Record<string, any>;
}

export interface SectionBrief {
  sectionTitle: string;
  questionRange: string;
  type: string;
  points: number;
}

export interface PaperBrief {
  title: string;
  subject: string;
  grade: string;
  estimatedDuration: number;
  totalPoints: number;
  totalQuestions: number;
  sections: SectionBrief[];
  hasMathFormulas: boolean;
  hasImages: boolean;
  specialNotes: string[];
}

export interface StepLog {
  step: JobStatus;
  agentRole?: string;
  title: string;
  message: string;
  timestamp: number;
  percent: number;
}

export interface GenerationJob {
  id: string;
  ownerId?: string;
  createdAt: number;
  updatedAt: number;
  status: JobStatus;
  progressPercent: number;
  fileName: string;
  engine?: 'antigravity-api' | 'antigravity' | 'qwen' | 'sample';
  mode?: UploadMode;
  mockOptions?: MockExamOptions;
  liveActivity?: string;
  hasCustomHtml?: boolean;
  auditReport?: Record<string, any>;
  requestedPaperId?: string;
  force?: boolean;
  paperId?: string;
  brief?: PaperBrief;
  htmlArtifact?: string;
  steps: StepLog[];
  error?: string;
}
