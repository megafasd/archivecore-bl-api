import { countTokens as gptCountTokens } from 'gpt-tokenizer';

/**
 * Approximate token count (OpenAI o200k_base BPE). Ollama exposes no tokenize
 * endpoint, so this is used for chunk sizing and prompt budgeting only; the
 * real per-response counts come from Ollama's prompt_eval_count / eval_count.
 */
export function countTokens(text: string): number {
  return text ? gptCountTokens(text) : 0;
}
