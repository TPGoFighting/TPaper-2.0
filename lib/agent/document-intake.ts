import { DocumentPackage, UploadedSourceFile } from './types';

interface PdfParser {
  getText: (options?: Record<string, unknown>) => Promise<{
    text: string;
    pages: Array<{ text: string }>;
  }>;
  getScreenshot: (options: Record<string, unknown>) => Promise<{
    pages: Array<{ pageNumber: number; dataUrl?: string }>;
  }>;
  destroy: () => Promise<void>;
}

const HTML_NAMED_ENTITIES: Readonly<Record<string, string>> = {
  nbsp: ' ',
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
  sol: '/',
  grave: '`',
  dollar: '$',
  times: '×',
  divide: '÷',
  plusmn: '±',
  le: '≤',
  ge: '≥',
  ne: '≠',
  mdash: '—',
  ndash: '–',
  hellip: '…',
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (!entity.startsWith('#')) {
      return Object.hasOwn(HTML_NAMED_ENTITIES, entity) ? HTML_NAMED_ENTITIES[entity] : match;
    }
    const codePoint = entity[1]?.toLowerCase() === 'x'
      ? Number.parseInt(entity.slice(2), 16)
      : Number(entity.slice(1));
    return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff)
      ? String.fromCodePoint(codePoint)
      : '';
  });
}

function formatEmbeddedPaperData(rawJson: string): string | undefined {
  try {
    const data = JSON.parse(rawJson) as Record<string, unknown>;
    if (!data || typeof data !== 'object' || !Array.isArray(data.questions) || !data.questions.length) return undefined;
    const lines: string[] = [];
    if (typeof data.title === 'string' && data.title.trim()) lines.push(data.title.trim());
    if (typeof data.subject === 'string' && data.subject.trim()) lines.push(`学科：${data.subject.trim()}`);
    if (typeof data.description === 'string' && data.description.trim()) lines.push(data.description.trim());
    const passages = data.passages && typeof data.passages === 'object' ? data.passages as Record<string, unknown> : undefined;
    if (passages) {
      for (const [key, value] of Object.entries(passages)) {
        if (typeof value === 'string' && value.trim()) lines.push(`【材料 ${key}】\n${value.trim()}`);
        else if (value && typeof value === 'object') {
          const rec = value as Record<string, unknown>;
          const body = typeof rec.content === 'string' ? rec.content.trim() : '';
          if (body) lines.push(`【材料 ${typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : key}】\n${body}`);
        }
      }
    }
    for (const q of data.questions as Array<Record<string, unknown>>) {
      if (!q || typeof q !== 'object') continue;
      const head = [
        typeof q.section === 'string' ? q.section.trim() : '',
        q.id !== undefined ? `第 ${q.id} 题` : '',
      ].filter(Boolean).join(' · ');
      const parts: string[] = [];
      if (head) parts.push(head);
      if (typeof q.question === 'string' && q.question.trim()) parts.push(q.question.trim());
      if (typeof q.formula === 'string' && q.formula.trim()) parts.push(`$${q.formula.trim()}$`);
      if (Array.isArray(q.options)) {
        for (const opt of q.options as Array<Record<string, unknown>>) {
          if (opt && typeof opt === 'object' && typeof opt.key === 'string' && typeof opt.text === 'string') {
            parts.push(`${opt.key}. ${opt.text.trim()}`);
          }
        }
      }
      if (typeof q.correctAnswer === 'string' && q.correctAnswer.trim()) {
        parts.push(`参考答案：${q.correctAnswer.trim()}`);
      } else if (Array.isArray(q.correctAnswer) && q.correctAnswer.length) {
        parts.push(`参考答案：${q.correctAnswer.map(String).join('；')}`);
      }
      if (typeof q.explanation === 'string' && q.explanation.trim()) {
        parts.push(`解析：${q.explanation.trim()}`);
      }
      if (parts.length) lines.push(parts.join('\n'));
    }
    return lines.join('\n\n').trim() || undefined;
  } catch {
    return undefined;
  }
}

export function extractHtmlDocumentText(rawHtml: string): string {
  const embeddedMatch = /<script\b[^>]*\bid=["']tpaper-data["'][^>]*>([\s\S]*?)<\/script>/i.exec(rawHtml);
  if (embeddedMatch) {
    const formatted = formatEmbeddedPaperData(embeddedMatch[1]);
    if (formatted) return formatted;
  }

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(rawHtml);
  const titleText = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, '')).trim() : '';

  const codeBlocks: string[] = [];
  let text = rawHtml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, '')
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_match, inner: string) => {
      const cleaned = decodeHtmlEntities(
        inner.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?code\b[^>]*>/gi, '').replace(/<[^>]+>/g, ''),
      ).replace(/\r\n?/g, '\n').trim();
      const token = `\n__TPAPER_PRE_${codeBlocks.length}__\n`;
      codeBlocks.push(cleaned ? `\n\`\`\`\n${cleaned}\n\`\`\`\n` : '');
      return token;
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code\s*>/gi, (_match, inner: string) => {
      const cleaned = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim();
      return cleaned ? `\`${cleaned}\`` : '';
    })
    .replace(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)\s*>/gi, (_match, cell: string) => ` ${cell.replace(/<[^>]+>/g, ' ').trim()} |`)
    .replace(/<\/tr\s*>/gi, '\n')
    .replace(/<br\s*\/?>|<hr\s*\/?>|<\/(?:p|div|li|h[1-6]|section|article|blockquote|dd|dt|table|ul|ol)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  text = decodeHtmlEntities(text).replace(/\r\n?/g, '\n');
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/__TPAPER_PRE_(\d+)__/g, (_match, idx: string) => codeBlocks[Number(idx)] ?? '');

  if (titleText && !text.startsWith(titleText)) {
    text = `${titleText}\n\n${text}`;
  }
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

export async function intakeDocuments(
  fileName: string,
  files: UploadedSourceFile[],
): Promise<DocumentPackage> {
  if (!files.length) return intakeDocument(fileName);
  if (files.length === 1) return intakeDocument(files[0].fileName, files[0].content);

  const docs = await Promise.all(files.map((file) => intakeDocument(file.fileName, file.content)));
  let pageNumber = 1;
  const pages = docs.flatMap((doc) => doc.pages.map((page) => ({ ...page, pageNumber: pageNumber++ })));
  const extractedText = docs
    .map((doc) => doc.extractedText ? `--- ${doc.filename} ---\n${doc.extractedText}` : '')
    .filter(Boolean)
    .join('\n\n');
  const fileSizeBytes = docs.reduce((sum, doc) => sum + doc.fileSizeBytes, 0);
  const first = docs[0];

  return {
    filename: fileName,
    sourceType: docs.every((doc) => doc.sourceType === first.sourceType) ? first.sourceType : 'image',
    fileSizeBytes,
    extractedText,
    pages,
    metadata: {
      parsedAt: Date.now(),
      fileCount: docs.length,
      totalPages: pages.length,
      isScanned: docs.some((doc) => Boolean(doc.metadata?.isScanned)),
      extractionStatus: docs.some((doc) => Boolean(doc.metadata?.isScanned)) ? 'ocr-required' : 'text-extracted',
      charCount: extractedText.length,
    },
  };
}

/**
 * 01 / Document Intake Agent
 * 解析上传的 PDF、DOCX、图片或文本，转换为统一的 DocumentPackage 结构。
 */
export async function intakeDocument(
  filename: string,
  rawContent?: string | Buffer | Uint8Array,
  fileSizeBytes: number = 0
): Promise<DocumentPackage> {
  const extension = filename.split('.').pop()?.toLowerCase() || 'pdf';
  let sourceType: DocumentPackage['sourceType'] = 'pdf';

  if (['doc', 'docx'].includes(extension)) {
    sourceType = 'docx';
  } else if (['jpg', 'jpeg', 'png', 'webp', 'bmp'].includes(extension)) {
    sourceType = 'image';
  } else if (['txt', 'md', 'html', 'htm'].includes(extension)) {
    sourceType = 'text';
  }

  let extractedText = '';
  let pageTexts: string[] = [];
  let totalPages = 0;
  let pdfBytes: Uint8Array | undefined;
  let pdfParser: PdfParser | undefined;

  if (extension === 'html' || extension === 'htm') {
    const rawHtml = typeof rawContent === 'string'
      ? rawContent
      : rawContent ? Buffer.from(rawContent).toString('utf8') : '';
    const htmlText = rawHtml ? extractHtmlDocumentText(rawHtml) : '';
    if (htmlText) {
      extractedText = htmlText;
      pageTexts = [htmlText];
      totalPages = 1;
    }
  }

  // 针对 PDF 二进制文件使用 unpdf 提取全部页面的真实文本
  if (extension === 'pdf' && rawContent && typeof rawContent !== 'string') {
    try {
      let uint8: Uint8Array;
      if (Buffer.isBuffer(rawContent)) {
        uint8 = new Uint8Array(rawContent.buffer.slice(rawContent.byteOffset, rawContent.byteOffset + rawContent.byteLength));
      } else if (rawContent instanceof Uint8Array) {
        uint8 = new Uint8Array(rawContent.buffer.slice(rawContent.byteOffset, rawContent.byteOffset + rawContent.byteLength));
      } else {
        uint8 = new Uint8Array(rawContent as any);
      }
      pdfBytes = uint8;

      const { PDFParse } = await import(/* webpackIgnore: true */ 'pdf-parse');
      pdfParser = new PDFParse({ data: Buffer.from(uint8) }) as PdfParser;
      const res = await pdfParser.getText({ pageJoiner: '\n' });
      totalPages = res.pages.length;
      pageTexts = res.pages.map((page) => page.text || '');
      extractedText = res.text || pageTexts.join('\n');
    } catch (err) {
      console.warn('unpdf 解析异常:', err);
    }
  }

  if (!extractedText && typeof rawContent === 'string' && rawContent.length > 0) {
    extractedText = rawContent;
    pageTexts = [rawContent];
    totalPages = 1;
  }

  if (totalPages === 0) totalPages = pageTexts.length || 1;
  if (pageTexts.length === 0) pageTexts = Array.from({ length: totalPages }, () => '');

  const resolvedFileSizeBytes = fileSizeBytes || (
    typeof rawContent === 'string' ? Buffer.byteLength(rawContent, 'utf8') : rawContent?.byteLength || 0
  );
  const meaningfulTextLength = extractedText.replace(/\s+/g, '').length;
  const hasMeaningfulText = meaningfulTextLength >= 100;
  const isScanned = sourceType === 'image' || (sourceType === 'pdf' && !hasMeaningfulText);

  const pages: DocumentPackage['pages'] = pageTexts.map((text, index) => ({
    pageNumber: index + 1,
    text: text.slice(0, 4000),
  }));

  if (isScanned && sourceType === 'pdf' && pdfBytes) {
    try {
      if (!pdfParser) {
        const { PDFParse } = await import(/* webpackIgnore: true */ 'pdf-parse');
        pdfParser = new PDFParse({ data: Buffer.from(pdfBytes) }) as PdfParser;
      }
      const screenshots = await pdfParser.getScreenshot({ desiredWidth: 768, imageDataUrl: true, imageBuffer: false });
      for (const screenshot of screenshots.pages) {
        if (screenshot.dataUrl && pages[screenshot.pageNumber - 1]) {
          pages[screenshot.pageNumber - 1].imageUrl = screenshot.dataUrl;
        }
      }
    } catch (err) {
      console.warn('PDF 页面渲染异常，无法进入视觉 OCR:', err);
    }
  } else if (isScanned && sourceType === 'image' && rawContent && typeof rawContent !== 'string') {
    const bytes = Buffer.from(rawContent as Uint8Array);
    pages[0].imageUrl = `data:image/${extension === 'jpg' ? 'jpeg' : extension};base64,${bytes.toString('base64')}`;
  }

  await pdfParser?.destroy();

  return {
    filename,
    sourceType,
    fileSizeBytes: resolvedFileSizeBytes,
    extractedText,
    pages,
    metadata: {
      parsedAt: Date.now(),
      extension,
      totalPages,
      isScanned,
      extractionStatus: isScanned ? 'ocr-required' : 'text-extracted',
      charCount: extractedText.length,
    }
  };
}
