// Asks questions in a fresh conversation and prints retrieval, answer, citations and tokens.
//   node scripts/ask.mjs [--personality=<id>] "question 1" "question 2" ...
const base = process.env.API ?? 'http://localhost:3000/rag/v1';
const conv = await (await fetch(`${base}/conversations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();

const args = process.argv.slice(2);
const personality = args.find((a) => a.startsWith('--personality='))?.split('=')[1];
const questions = args.filter((a) => !a.startsWith('--personality='));

const fmt = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

for (const q of questions) {
  const res = await fetch(`${base}/conversations/${conv.id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: q, ...(personality ? { personality } : {}) }),
  });
  let retrieval, done, error, suggestions;
  for (const block of (await res.text()).split('\n\n')) {
    const event = block.match(/^event: (.*)$/m)?.[1];
    const data = block.match(/^data: (.*)$/m)?.[1];
    if (event === 'retrieval') retrieval = JSON.parse(data);
    if (event === 'done') done = JSON.parse(data);
    if (event === 'suggestions') suggestions = JSON.parse(data).items;
    if (event === 'error') error = JSON.parse(data).message;
  }
  console.log(`\nQ: ${q}`);
  if (error) {
    console.log(`ERROR: ${error}`);
    continue;
  }
  console.log(`   route: ${retrieval.route}${retrieval.items ? ` (${retrieval.items.length} items)` : ''}`);
  for (const h of retrieval.hits) {
    const at = h.startMs >= 0 ? ` @ ${fmt(h.startMs)}-${fmt(h.endMs)}` : '';
    console.log(`   ${h.reason.padEnd(15)} sim=${h.similarity.toFixed(3)} ${h.filename}${at}${h.hasFrame ? ' [frame]' : ''}`);
  }
  console.log(`A: ${done.message.content.trim().replace(/\s+/g, ' ')}`);
  const cited = done.message.citations.filter((c) => c.cited);
  console.log(`   cited: ${cited.map((c) => `[${c.n}] ${c.filename}${c.startMs >= 0 ? ` @ ${fmt(c.startMs)}` : ''}`).join(', ') || 'none'}`);
  if (suggestions) console.log(`   suggestions: ${suggestions.join(' | ')}`);
  console.log(`   tokens: prompt ${done.usage.promptTokens} (est ${done.usage.estimatedPromptTokens}), completion ${done.usage.completionTokens}`);
}
await fetch(`${base}/conversations/${conv.id}`, { method: 'DELETE' });
