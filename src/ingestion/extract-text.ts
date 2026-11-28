import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { PDFParse } from 'pdf-parse';

/** Extracts plain text from .txt, .md and .pdf files. */
export async function extractText(path: string): Promise<string> {
  const data = await readFile(path);
  if (extname(path).toLowerCase() !== '.pdf') return data.toString('utf8');

  const parser = new PDFParse({ data });
  try {
    const result = await parser.getText();
    return result.text;
  } finally {
    await parser.destroy();
  }
}
