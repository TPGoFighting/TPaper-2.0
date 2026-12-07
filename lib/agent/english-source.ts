import type { Question, SamplePaper } from '../sample-papers';

export const isEnglishExam = (paper: Pick<SamplePaper, 'subject' | 'title'>) =>
  /英语|\bEnglish\b/i.test(paper.subject) || /英语/.test(paper.title);

export function englishWritingKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const compact = value.replace(/\s/g, '');
  const number = compact.match(/^(?:writing|写作)-([12])$/)?.[1];
  if (number) return 'writing-' + number;
  const label = compact.match(/^写作第([一二])节$/)?.[1];
  if (label) return label === '一' ? 'writing-1' : 'writing-2';
}

function sectionFor(question: Question): string | undefined {
  const passage = question.passageId ?? '';
  if (passage.startsWith('listening-') || /听力/.test(question.section)) return '听力';
  if (passage.startsWith('reading-') || /阅读理解|七选五/.test(question.section)) {
    return question.options?.length === 7 || /七选五/.test(question.section) ? '七选五' : '阅读理解';
  }
  if (passage.startsWith('cloze-') || /完形/.test(question.section)) return '完形填空';
  if (passage.startsWith('grammar-') || /语法填空/.test(question.section)) return '语法填空';
  if (/语言运用/.test(question.section)) {
    if (question.type === 'fill-blank') return '语法填空';
    if (question.type === 'single-choice') return '完形填空';
  }
  if (question.type === 'long-answer' && (passage.startsWith('writing-') || /写作/.test(question.section))) return '写作';
}

function sourceQuestionKey(question: Question): string | undefined {
  const section = sectionFor(question);
  if (!section) return undefined;
  if (section === '写作') return englishWritingKey(question.passageId) ?? englishWritingKey(question.sourceNumber)
    ?? englishWritingKey(question.section);
  if (/^\d+$/.test(question.sourceNumber ?? '')) return section + ':' + Number(question.sourceNumber);
}

export function hasOverlappingEnglishQuestions(paper: SamplePaper): boolean {
  if (!isEnglishExam(paper)) return false;
  const seen = new Set<string>();
  return paper.questions.some((question) => {
    const number = question.sourceNumber;
    const stem = question.question.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const keys = [sourceQuestionKey(question), number && question.type !== 'long-answer' && `stem:${number}:${stem}`]
      .filter((key): key is string => Boolean(key));
    if (keys.some((key) => seen.has(key))) return true;
    keys.forEach((key) => seen.add(key));
    return false;
  });
}

function writingExemplars(source: string) {
  const exemplars = new Map<string, string>();
  let inAnswerKey = false;
  let inWriting = false;
  let section: string | undefined;
  let lines: string[] = [];
  function save() {
    const paragraphs = lines.join('\n').trim().split(/\n{2,}/).map((part) => part.replace(/\n/g, ' '));
    if (section && paragraphs.join(' ').length > 70) exemplars.set(section, paragraphs.join('\n\n'));
    lines = [];
  }
  for (const line of source.split('\n')) {
    const compact = line.replace(/\s/g, '');
    if (/英语(?:学科)?答案$/.test(compact)) inAnswerKey = true;
    if (!inAnswerKey) continue;
    if (/^第.{1,2}部分[:：]?写作/.test(compact)) inWriting = true;
    if (!inWriting) continue;
    if (/^听力(?:原文|材料)$/.test(compact)) break;
    const heading = compact.match(/^第([一二])节.*满分\d+分/);
    if (heading) {
      save();
      section = heading[1] === '一' ? 'writing-1' : 'writing-2';
    } else if (section && (!compact || /^[a-z"'“‘]/i.test(line.trim()))) {
      if (!/vx\s*[:：]/i.test(line)) lines.push(line.trim());
    }
  }
  save();
  return exemplars;
}

export function reconcileEnglishSource(paper: SamplePaper, source: string): void {
  if (!isEnglishExam(paper)) return;
  const compact = source.replace(/\s+/g, '');
  const listening = new Map<number, string>();
  for (const [, text, start, end] of compact.matchAll(/听第(\d+)段材料.{0,8}?回答第(\d+)[、,，至到—–-](\d+)/g)) {
    if (+end - +start > 8) continue;
    if (+text === +start) {
      for (let number = 1; number < +start; number++) {
        if (paper.passages?.['listening-' + number]) listening.set(number, 'listening-' + number);
      }
    }
    for (let number = +start; number <= +end; number++) listening.set(number, 'listening-' + text);
  }
  const readingPoints = Number(compact.match(/阅读理解.{0,55}?每小题(\d+(?:\.\d+)?)分/)?.[1]);
  const exemplars = writingExemplars(source);
  const selected = new Map<string | number, Question>();
  const rank = (question: Question) => (question.options?.length ?? 0) * 4
    + Number(Boolean(question.passageId && paper.passages?.[question.passageId])) * 2
    + Number(question.answerFromSource === true);
  for (const question of paper.questions) {
    const transcript = question.type === 'single-choice' && listening.get(Number(question.sourceNumber));
    if (transcript && paper.passages?.[transcript]) {
      question.passageId = transcript;
      question.section = '听力';
    }
    const section = sectionFor(question);
    const key = sourceQuestionKey(question) ?? question.id;
    if (section) question.section = section;
    if (section === '写作' && typeof key === 'string') {
      question.sourceNumber = key;
      if (paper.passages?.[key]) question.passageId = key;
      const exemplar = exemplars.get(key);
      if (exemplar && (!question.answerFromSource || String(question.correctAnswer).length < 70)) {
        question.correctAnswer = exemplar;
        question.answerFromSource = true;
        delete question.answerUnconfirmed;
      }
    }
    if ((section === '阅读理解' || section === '七选五') && readingPoints > 0 && readingPoints <= 5) {
      question.points = readingPoints;
    }
    const previous = selected.get(key);
    if (!previous || rank(question) > rank(previous)) selected.set(key, question);
  }
  paper.questions = Array.from(selected.values());
  paper.questions.forEach((question, index) => { question.id = index + 1; });
}
