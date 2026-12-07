import { getPaperById, getPaperHtmlById, hasLegacyCustomPaperHtml } from './agent/orchestrator';
import { generateStandaloneTestHtml } from './html-generator';
import { SAMPLE_PAPERS, type SamplePaper } from './sample-papers';

export function resolvePublishedPaper(slug: string): SamplePaper | undefined {
  return getPaperById(slug);
}

export function resolvePublishedPaperHtml(slug: string, paper = getPaperById(slug)): string | undefined {
  const html = getPaperHtmlById(slug);
  if (paper?.questions.length && html?.includes('<script id="tpaper-data" type="application/json">')
    && html.includes('function triggerKaTeX()') && html.includes('const useViewerBridge = ')
    && !hasLegacyCustomPaperHtml(slug)) return undefined;
  return html;
}

export function resolvePaperWithHtml(id: string, origin: string) {
  const paper = getPaperById(id) || SAMPLE_PAPERS[id];
  if (!paper) return undefined;
  const customHtml = resolvePublishedPaperHtml(id, paper);
  return {
    paper,
    hasCustomHtml: customHtml !== undefined,
    html: customHtml ?? generateStandaloneTestHtml(paper, {
      gradingEndpoint: `${origin}/api/papers/grade`,
      parentOrigin: origin,
    }),
  };
}
