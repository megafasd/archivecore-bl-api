// Generates TypeScript types and NestJS decorators from proto/*.proto with ts-proto.
// Uses the protoc binary bundled in grpc-tools, so no host install is needed.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '..');
const isWin = process.platform === 'win32';

const protoc = join(
  require.resolve('grpc-tools/package.json'),
  '..',
  'bin',
  isWin ? 'protoc.exe' : 'protoc',
);
const plugin = join(
  root,
  'node_modules',
  '.bin',
  isWin ? 'protoc-gen-ts_proto.cmd' : 'protoc-gen-ts_proto',
);
const protoDir = join(root, 'proto');
const outDir = join(root, 'libs', 'contracts', 'src');
const files = readdirSync(protoDir).filter((f) => f.endsWith('.proto'));

mkdirSync(outDir, { recursive: true });
execFileSync(
  protoc,
  [
    `--plugin=protoc-gen-ts_proto=${plugin}`,
    `--ts_proto_out=${outDir}`,
    '--ts_proto_opt=nestJs=true,forceLong=number,addGrpcMetadata=false',
    `-I${protoDir}`,
    ...files.map((f) => join(protoDir, f)),
  ],
  { stdio: 'inherit' },
);
console.log(`Generated ${files.join(', ')} -> libs/contracts/src`);
