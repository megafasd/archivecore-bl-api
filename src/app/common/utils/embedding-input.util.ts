/**
 * The text a chunk is embedded from: its file name, then its content.
 *
 * A chunk on its own often does not say what it belongs to ("Total due:
 * 12,400" could be from any statement), so questions that name the item
 * ("what is due on the Velora statement?") miss it. Prefixing the file name
 * gives every chunk that context. Only the embedding and the reranker see the
 * prefix: the stored content, citations and corrections are unchanged.
 *
 * Every embedding of a chunk (ingestion and re-embedding after a correction)
 * must use this, so vectors stay comparable. The reranker scores candidates
 * from the same input, or it drops chunks that search found through the name.
 */
export function embeddingInput(filename: string, content: string): string {
  const name = filename.trim();
  return name ? `File: ${name}\n${content}` : content;
}
