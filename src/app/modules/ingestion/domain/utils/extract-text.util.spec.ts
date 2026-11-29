import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractText, renderPdfPage, scannedPages } from './extract-text.util';

/**
 * A minimal two-page PDF: page 1 has a line of text, page 2 has none (as a
 * scan's text layer would). Offsets in the xref table are computed, so the
 * file is valid rather than relying on the parser's repair.
 */
function twoPagePdf(): Buffer {
  const text = 'BT /F1 18 Tf 72 720 Td (Invoice total due 12400) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Length 0 >>\nstream\n\nendstream',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('extractText', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'extract-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('reads a PDF page by page and finds the page with no text layer', async () => {
    const pdf = join(dir, 'source.pdf');
    await writeFile(pdf, twoPagePdf());
    const extracted = await extractText(pdf);
    expect(extracted.paged).toBe(true);
    expect(extracted.pages.map((p) => p.page)).toEqual([1, 2]);
    expect(extracted.pages[0].text).toContain('Invoice total due 12400');
    expect(scannedPages(extracted)).toEqual([2]);
  });

  it('renders a page to a PNG for OCR', async () => {
    const pdf = join(dir, 'render.pdf');
    await writeFile(pdf, twoPagePdf());
    const png = await renderPdfPage(pdf, 2, 400);
    // PNG signature.
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  });

  it('reads plain text as one unpaged page', async () => {
    const md = join(dir, 'source.md');
    await writeFile(md, '# Notes\nhello');
    const extracted = await extractText(md);
    expect(extracted).toEqual({
      paged: false,
      pages: [{ page: 0, text: '# Notes\nhello' }],
    });
    expect(scannedPages(extracted)).toEqual([]);
  });
});
