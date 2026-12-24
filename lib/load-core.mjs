import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(LIB_DIR, '..');

/**
 * Resolve the Layer-1 `eucli-projects/release-workflows` directory.
 * Precedence: explicit `coreDir` > `process.env.RELEASE_CORE_DIR` > sibling `../release-workflows`.
 */
export function resolveReleaseCoreDir(coreDir) {
  const candidate = coreDir || process.env.RELEASE_CORE_DIR || path.resolve(REPO_ROOT, '..', 'release-workflows');
  return path.resolve(candidate);
}

/**
 * Dynamically load the Layer-1 `eucli-projects/release-workflows` programmatic entrypoint.
 * Always uses `pathToFileURL` for cross-platform (Windows & POSIX) ESM compatibility.
 */
export async function loadReleaseCore(coreDir) {
  const resolvedDir = resolveReleaseCoreDir(coreDir);
  const entryPath = path.join(resolvedDir, 'lib', 'index.mjs');
  if (!fs.existsSync(entryPath) || !fs.statSync(entryPath).isFile()) {
    throw new Error(
      `无法加载 Layer-1 release-workflows 核心入口：${entryPath} 不存在。` +
        `请通过 --core <dir> 或环境变量 RELEASE_CORE_DIR 指定 release-workflows 目录。`,
    );
  }
  return import(pathToFileURL(entryPath).href);
}
