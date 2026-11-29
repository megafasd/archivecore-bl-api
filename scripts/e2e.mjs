// End-to-end checks against a running stack (Business Layer -> Service Layer -> Postgres, Ollama).
//   node scripts/e2e.mjs <library-file> <attachment-file> [base-url, default http://localhost:3000/rag/v1]
// The library file must contain the answer to LIBRARY_Q, the attachment the answer to ATTACH_Q.
// Override the questions and expected substrings with env vars.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const [libraryFile, attachmentFile, base = 'http://localhost:3000/rag/v1'] = process.argv.slice(2);
const LIBRARY_Q = process.env.LIBRARY_Q ?? 'How many days of paid annual leave do Zorblax employees get?';
const LIBRARY_A = process.env.LIBRARY_A ?? '27';
const ATTACH_Q = process.env.ATTACH_Q ?? 'What is the codename of the Q3 launch?';
const ATTACH_A = process.env.ATTACH_A ?? 'HERON';
const UNRELATED_Q = 'What is the boiling point of water at sea level in Celsius?';

const json = async (res) => {
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
};
const api = (path, init) => fetch(base + path, init).then(json);
const post = (path, body) =>
  api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });

async function upload(path, file) {
  const form = new FormData();
  form.append('file', new Blob([await readFile(file)]), basename(file));
  return api(path, { method: 'POST', body: form });
}

async function waitReady(id) {
  for (let i = 0; i < 600; i++) {
    const d = await api(`/documents/${id}`);
    if (d.status === 'ready') return d;
    if (d.status === 'failed') throw new Error(`ingestion failed: ${d.error}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('timed out waiting for ingestion');
}

/** Sends a message and collects the SSE stream into { retrieval, answer, done }. */
async function ask(conversationId, content) {
  const res = await fetch(`${base}/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  assert.equal(res.headers.get('content-type')?.split(';')[0], 'text/event-stream');
  const out = { answer: '' };
  for (const block of (await res.text()).split('\n\n')) {
    const event = block.match(/^event: (.*)$/m)?.[1];
    const data = block.match(/^data: (.*)$/m)?.[1];
    if (!event) continue;
    const payload = JSON.parse(data);
    if (event === 'token') out.answer += payload.text;
    else if (event === 'error') throw new Error(payload.message);
    else out[event] = payload;
  }
  const used = out.retrieval.hits.filter((h) => h.reason === 'used');
  console.log(`\nQ: ${content}\n   query: ${out.retrieval.query}`);
  for (const h of out.retrieval.hits.slice(0, 3)) {
    console.log(`   ${h.reason.padEnd(15)} sim=${h.similarity.toFixed(3)} v#${h.vectorRank} t#${h.textRank} ${h.filename}`);
  }
  console.log(`A: ${out.answer.trim().replace(/\s+/g, ' ').slice(0, 220)}`);
  console.log(`   tokens: prompt ${out.done.usage.promptTokens} (est ${out.done.usage.estimatedPromptTokens}), completion ${out.done.usage.completionTokens}`);
  return { ...out, used };
}

const health = await api('/health');
assert.equal(health.ok, true, JSON.stringify(health));

const lib = await upload('/documents', libraryFile);
await waitReady(lib.id);
const chunks = await api(`/documents/${lib.id}/chunks`);
console.log(`library: ${lib.filename} -> ${chunks.length} chunks, dim ${chunks[0].embeddingDim}`);

const chatA = await post('/conversations');
const chatB = await post('/conversations');
const att = await upload(`/conversations/${chatA.id}/attachments`, attachmentFile);
await waitReady(att.id);

// 1. Library knowledge is used and cited.
let r = await ask(chatA.id, LIBRARY_Q);
assert.ok(r.used.some((h) => h.documentId === lib.id), 'library chunk not used');
assert.match(r.answer, new RegExp(LIBRARY_A, 'i'));
assert.ok(r.done.message.citations.some((c) => c.cited), 'answer cites nothing');
if (lib.modality !== 'text') {
  const cited = r.done.message.citations.find((c) => c.cited && c.documentId === lib.id);
  assert.ok(cited && cited.startMs >= 0, 'media citation has no timestamp');
  console.log(`   cited ${lib.filename} @ ${cited.startMs} - ${cited.endMs} ms`);
}

// 2. An unrelated question uses no context and cites nothing.
r = await ask(chatA.id, UNRELATED_Q);
assert.equal(r.used.length, 0, 'unrelated question used context');
assert.doesNotMatch(r.answer, /\[\d+\]/, 'invented citation');

// 3. A conversation attachment is found inside its conversation ...
r = await ask(chatA.id, ATTACH_Q);
assert.ok(r.used.some((h) => h.documentId === att.id), 'attachment not used in its conversation');
assert.match(r.answer, new RegExp(ATTACH_A, 'i'));

// ... and never from another one.
r = await ask(chatB.id, ATTACH_Q);
assert.ok(!r.retrieval.hits.some((h) => h.documentId === att.id), 'attachment leaked into another conversation');

// 4. Messages persist with real token counts.
const history = await api(`/conversations/${chatA.id}/messages`);
assert.equal(history.length, 6);
assert.ok(history[1].promptTokens > 0 && history[1].completionTokens > 0);

// Clean up.
await api(`/conversations/${chatA.id}`, { method: 'DELETE' });
await api(`/conversations/${chatB.id}`, { method: 'DELETE' });
await assert.rejects(api(`/documents/${att.id}`), /404/);
await api(`/documents/${lib.id}`, { method: 'DELETE' });
console.log('\nall e2e checks passed');
