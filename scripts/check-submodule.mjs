// Fails early with a clear message when the common-proto submodule is not checked out.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
if (!existsSync(join(root, 'src', 'app', 'common-proto', 'messages')) || !existsSync(join(root, 'src', 'app', 'common-proto', 'proto'))) {
  console.error(
    'src/app/common-proto is missing: the gRPC contracts are a git submodule. Run\n' +
      '  git submodule update --init\n' +
      '(cloned from a local folder instead of GitHub? add -c protocol.file.allow=always after git).',
  );
  process.exit(1);
}
