import { Inject, Injectable } from '@nestjs/common';
import { mkdir, rename, rm } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';
import { APP_CONFIG, type AppConfig } from '../configs/app.config';

/**
 * Files live on a volume owned by the Business Layer; the database only stores
 * metadata and paths relative to this root.
 *
 *   <root>/uploads/<documentId>/source<.ext>   original upload
 *   <root>/frames/<documentId>/<n>.jpg         video keyframes
 *   <root>/tmp/                                multer staging area
 */
@Injectable()
export class StorageService {
  readonly root: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.root = config.storageDir;
  }

  get tmpDir() {
    return join(this.root, 'tmp');
  }

  sourcePath(documentId: string, filename: string): string {
    return join(
      this.root,
      'uploads',
      documentId,
      `source${extname(filename).toLowerCase()}`,
    );
  }

  framesDir(documentId: string): string {
    return join(this.root, 'frames', documentId);
  }

  workDir(documentId: string): string {
    return join(this.root, 'work', documentId);
  }

  async ensureDirs() {
    await mkdir(this.tmpDir, { recursive: true });
  }

  /** Moves a staged upload to its permanent location. */
  async adoptUpload(
    tmpPath: string,
    documentId: string,
    filename: string,
  ): Promise<string> {
    const target = this.sourcePath(documentId, filename);
    await mkdir(resolve(target, '..'), { recursive: true });
    await rename(tmpPath, target);
    return target;
  }

  async removeDocument(documentId: string) {
    for (const dir of ['uploads', 'frames', 'work']) {
      await rm(join(this.root, dir, documentId), {
        recursive: true,
        force: true,
      });
    }
  }

  /** Root-relative path for storing in the database. */
  toRelative(absPath: string): string {
    return relative(this.root, absPath).split(sep).join('/');
  }

  /** Resolves a stored relative path, refusing anything that escapes the root. */
  fromRelative(relPath: string): string {
    const abs = resolve(this.root, relPath);
    if (!abs.startsWith(this.root + sep))
      throw new Error(`path escapes storage: ${relPath}`);
    return abs;
  }
}
