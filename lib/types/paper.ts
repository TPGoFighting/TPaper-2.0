export interface PaperFigure {
  svg: string;
  caption?: string;
}

export interface PaperPassage {
  id: string;
  title?: string;
  content: string;
  contentZh?: string;
}

export interface PassageHighlight {
  quote: string;
  color?: 'yellow' | 'cyan' | 'pink' | 'green';
  note: string;
  tag?: string;
}

export type QuestionLayoutArchetype =
  | 'standard'
  | 'compact-grid'
  | 'derivation'
  | 'code-trace'
  | 'reading-split'
  | 'diagram-focus';

export interface QuestionPresentation {
  layout?: QuestionLayoutArchetype;
  optionColumns?: 1 | 2;
}

export type StudyAnnotationColor = 'orange' | 'blue' | 'red';

export interface StudyAnnotation {
  color: StudyAnnotationColor;
  label: string;
  text: string;
}

export interface Question {
  id: number;
  sourceNumber?: string;
  type: 'single-choice' | 'multiple-choice' | 'fill-blank' | 'long-answer';
  section: string;
  question: string;
  questionZh?: string;
  code?: string | { lang?: string; body: string };
  formula?: string;
  stemFigure?: string;
  answerFigure?: string;
  passageId?: string;
  passageHighlights?: PassageHighlight[];
  presentation?: QuestionPresentation;
  annotations?: StudyAnnotation[];
  image?: string;
  options?: { key: string; text: string; textZh?: string }[];
  correctAnswer: string | string[];
  answerUnconfirmed?: boolean;
  answerFromSource?: boolean;
  explanation: string;
  points: number;
}

export type PaperGenerationKind = 'transcribed' | 'mock-material' | 'mock-paper';
export type MockDifficulty = 'easy' | 'standard' | 'hard';
export type MockScale = 'match' | 'material' | 'custom' | 'quiz' | 'standard';

export interface Paper {
  id: string;
  ownerId?: string;
  title: string;
  subject: string;
  grade: string;
  school?: string;
  accessTier?: string;
  generationKind?: PaperGenerationKind;
  sourcePaperId?: string;
  difficulty?: MockDifficulty;
  durationMinutes: number;
  totalPoints: number;
  description: string;
  questions: Question[];
  figures?: Record<string, PaperFigure | string>;
  passages?: Record<string, PaperPassage | string>;
  enriching?: boolean;
  isBilingual?: boolean;
}

/** Legacy alias preserved for backward compatibility with older imports. */
export type SamplePaper = Paper;
