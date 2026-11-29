import { join } from 'node:path';

/**
 * Absolute path of a file under common-proto/proto. nest-cli copies the .proto
 * files into dist next to the compiled code, so this resolves the same way in
 * dist (dist/app/common/utils -> dist/app/common-proto/proto) and in src.
 */
export function getProtoPath(relative: string): string {
  return join(__dirname, '..', '..', 'common-proto', 'proto', relative);
}
