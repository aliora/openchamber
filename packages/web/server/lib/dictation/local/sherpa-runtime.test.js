import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { installSherpaRuntime, sherpaRuntimeTarballUrl } from './sherpa-runtime.js';

describe('installSherpaRuntime', () => {
  let tmp;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-sherpa-runtime-'));
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const packTarball = () => {
    const src = path.join(tmp, 'src');
    fs.mkdirSync(path.join(src, 'package'), { recursive: true });
    fs.writeFileSync(path.join(src, 'package', 'package.json'), '{"name":"sherpa-onnx-win-x64"}');
    fs.writeFileSync(path.join(src, 'package', 'sherpa-onnx.node'), 'addon');
    const tgz = path.join(tmp, 'pkg.tgz');
    execFileSync('tar', ['czf', tgz, '-C', src, 'package']);
    return fs.readFileSync(tgz);
  };

  it('points at the npm tarball of the matching version', () => {
    expect(sherpaRuntimeTarballUrl('sherpa-onnx-win-x64', '1.13.8')).toBe(
      'https://registry.npmjs.org/sherpa-onnx-win-x64/-/sherpa-onnx-win-x64-1.13.8.tgz',
    );
  });

  it('unpacks the package into the runtime node_modules and reports progress', async () => {
    const bytes = packTarball();
    const requested = [];
    const progress = [];
    const runtimeDir = path.join(tmp, 'speech-runtime');

    const dir = await installSherpaRuntime({
      runtimeDir,
      version: '1.13.8',
      packageName: 'sherpa-onnx-win-x64',
      fetchImpl: async (url) => {
        requested.push(url);
        return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
      },
      onProgress: (done, total) => progress.push([done, total]),
    });

    expect(requested).toEqual([sherpaRuntimeTarballUrl('sherpa-onnx-win-x64', '1.13.8')]);
    expect(dir).toBe(path.join(runtimeDir, 'node_modules', 'sherpa-onnx-win-x64'));
    expect(fs.readFileSync(path.join(dir, 'sherpa-onnx.node'), 'utf8')).toBe('addon');
    expect(progress.at(-1)).toEqual([bytes.length, bytes.length]);
    expect(fs.readdirSync(runtimeDir).filter((name) => name.startsWith('.staging'))).toEqual([]);
  });

  it('fails without leaving a package behind when the registry refuses', async () => {
    const runtimeDir = path.join(tmp, 'speech-runtime');
    await expect(
      installSherpaRuntime({
        runtimeDir,
        version: '1.13.8',
        packageName: 'sherpa-onnx-win-x64',
        fetchImpl: async () => new Response('nope', { status: 404, statusText: 'Not Found' }),
      }),
    ).rejects.toThrow('404');
    expect(fs.existsSync(path.join(runtimeDir, 'node_modules'))).toBe(false);
  });
});
