// Copies the gRPC contract from the Service Layer repo (its owner) and regenerates
// the TypeScript client types. Run after any change to ../service-layer/proto.
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const source = resolve(root, '..', 'service-layer', 'proto');
const target = join(root, 'proto');

mkdirSync(target, { recursive: true });
for (const file of readdirSync(source).filter((f) => f.endsWith('.proto'))) {
  copyFileSync(join(source, file), join(target, file));
  console.log(`synced proto/${file}`);
}

await import('./proto-gen.mjs');
