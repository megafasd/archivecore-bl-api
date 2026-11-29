import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { PDFParse } from 'pdf-parse';

/** One page of extracted text; page 0 for documents that have no pages. */
export interface PageText {
  page: number;
  text: string;
}

export interface ExtractedText {
  /** True for PDFs: chunks then carry their page number. */
  paged: boolean;
  pages: PageText[];
}

/** A page with fewer visible characters than this is taken to be scanned (an image of text). */
export const MIN_PAGE_CHARS = 20;

const isPdf = (path: string) => extname(path).toLowerCase() === '.pdf';

/** Extracts plain text from .txt, .md and .pdf files; a PDF page by page. */
export async function extractText(path: string): Promise<ExtractedText> {
  const data = await readFile(path);
  if (!isPdf(path))
    return { paged: false, pages: [{ page: 0, text: data.toString('utf8') }] };

  const parser = new PDFParse({ data });
  try {
    const result = await parser.getText();
    return {
      paged: true,
      pages: result.pages.map((p) => ({ page: p.num, text: p.text })),
    };
  } finally {
    await parser.destroy();
  }
}

/** Pages whose text layer is (nearly) empty: scans and photos of pages, to read by OCR. */
export function scannedPages(extracted: ExtractedText): number[] {
  if (!extracted.paged) return [];
  return extracted.pages
    .filter((p) => p.text.replace(/\s+/g, '').length < MIN_PAGE_CHARS)
    .map((p) => p.page);
}

/**
 * Renders PDF pages to PNG, for the vision model to read. One page per call
 * keeps memory flat on long scans.
 */
export async function renderPdfPage(
  path: string,
  page: number,
  width = 1280,
): Promise<Buffer> {
  const parser = new PDFParse({ data: await readFile(path) });
  try {
    const shot = await parser.getScreenshot({
      partial: [page],
      desiredWidth: width,
      imageBuffer: true,
      imageDataUrl: false,
    });
    const image = shot.pages[0]?.data;
    if (!image) throw new Error(`page ${page} could not be rendered`);
    return Buffer.from(image);
  } finally {
    await parser.destroy();
  }
}
