/**
 * User-triggered install of the sherpa-onnx platform package.
 *
 * Some installs ship sherpa-onnx-node without its native platform package
 * (seen on Windows x64). The package is fetched from the npm registry into a
 * runtime dir under the data dir; the loader looks there when the bundled
 * copy cannot be resolved. Never runs on its own: only the install route
 * calls it.
 */

import { createRequire } from 'module';
import { mkdir, rename, rm } from 'fs/promises';
import path from 'path';

import { downloadToFile, extractTarArchive } from './model-downloader.js';
import { sherpaPlatformPackageName } from './sherpa-loader.js';

const require = createRequire(import.meta.url);

const NPM_REGISTRY = 'https://registry.npmjs.org';

export function sherpaNodeVersion() {
  return require('sherpa-onnx-node/package.json').version;
}

export function sherpaRuntimeTarballUrl(packageName, version) {
  return `${NPM_REGISTRY}/${packageName}/-/${packageName}-${version}.tgz`;
}

/**
 * @param {{ runtimeDir: string, version?: string, packageName?: string,
 *           fetchImpl?: typeof fetch,
 *           onProgress?: (downloadedBytes: number, totalBytes: number | null) => void }} options
 * @returns {Promise<string>} the installed package dir
 */
export async function installSherpaRuntime({
  runtimeDir,
  version = sherpaNodeVersion(),
  packageName = sherpaPlatformPackageName(),
  fetchImpl = fetch,
  onProgress,
}) {
  const url = sherpaRuntimeTarballUrl(packageName, version);
  const archivePath = path.join(runtimeDir, '.downloads', path.basename(new URL(url).pathname));
  const stagingDir = path.join(runtimeDir, `.staging-${Date.now()}`);
  const packageDir = path.join(runtimeDir, 'node_modules', packageName);

  await downloadToFile(url, archivePath, onProgress, fetchImpl);
  try {
    await extractTarArchive(archivePath, stagingDir);
    await rm(packageDir, { recursive: true, force: true });
    await mkdir(path.dirname(packageDir), { recursive: true });
    // npm tarballs keep their files under a top-level `package/` directory.
    await rename(path.join(stagingDir, 'package'), packageDir);
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    await rm(archivePath, { force: true }).catch(() => undefined);
  }
  return packageDir;
}
