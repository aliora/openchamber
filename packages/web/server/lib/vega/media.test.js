import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { mediaKindOf, mediaPathsIn, mediaUrl, resolveMediaFile, takeFiles } from './media.js';

const tempTree = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vega-media-')));
  const project = path.join(root, 'project');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(project, 'out'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(project, 'out', 'shot.png'), 'png');
  fs.writeFileSync(path.join(project, 'notes.txt'), 'text');
  fs.writeFileSync(path.join(outside, 'secret.png'), 'png');
  return { root, project, outside };
};

describe('media paths', () => {
  it('knows pictures and clips by extension', () => {
    expect([mediaKindOf('a.PNG'), mediaKindOf('b.mov'), mediaKindOf('c.txt')]).toEqual(['image', 'video', undefined]);
  });

  it('finds absolute and home paths in a text, each once', () => {
    const text = 'Kaydettim: /tmp/out/shot.png ve `~/Movies/demo.mp4`. Tekrar: /tmp/out/shot.png, şu değil: shot.png.bak';
    expect(mediaPathsIn(text)).toEqual(['/tmp/out/shot.png', '~/Movies/demo.mp4']);
  });

  it('builds the raw-file route with the allowed directory', () => {
    expect(mediaUrl({ path: '/p/a b.png', directory: '/p' })).toBe('/api/fs/raw?path=%2Fp%2Fa+b.png&directory=%2Fp');
  });
});

describe('resolveMediaFile', () => {
  it('accepts a picture inside an allowed directory, relative to the job directory too', async () => {
    const { project } = tempTree();
    const expected = { path: path.join(project, 'out', 'shot.png'), directory: project, kind: 'image' };
    expect(await resolveMediaFile(path.join(project, 'out', 'shot.png'), [project])).toEqual(expected);
    expect(await resolveMediaFile('out/shot.png', [project], { cwd: project })).toEqual(expected);
  });

  it('refuses ../ escapes, symlinks out, non-media files, folders and relative paths without a base', async () => {
    const { project, outside } = tempTree();
    fs.symlinkSync(path.join(outside, 'secret.png'), path.join(project, 'link.png'));
    fs.symlinkSync(path.join(project, 'notes.txt'), path.join(project, 'notes.png'));
    expect(await resolveMediaFile(path.join(project, '..', 'outside', 'secret.png'), [project])).toBeNull();
    expect(await resolveMediaFile(path.join(project, 'link.png'), [project])).toBeNull();
    expect(await resolveMediaFile(path.join(project, 'notes.png'), [project])).toBeNull();
    expect(await resolveMediaFile(path.join(project, 'notes.txt'), [project])).toBeNull();
    expect(await resolveMediaFile('out/shot.png', [project])).toBeNull();
    expect(await resolveMediaFile(path.join(project, 'missing.png'), [project])).toBeNull();
  });
});

describe('files of a reply', () => {
  it('takes them out with their machine and caption and leaves the words', () => {
    expect(takeFiles('Hazır.\n<dosya makine="Pi5" ad="Ekran">\n- `/srv/a b.png`\n/srv/c.mp4\n</dosya>')).toEqual({
      files: [{ file: '/srv/a b.png', host: 'Pi5', caption: 'Ekran' }, { file: '/srv/c.mp4', host: 'Pi5', caption: 'Ekran' }],
      text: 'Hazır.\n ',
    });
  });

  it('takes a Markdown picture with a local path and leaves one on the web', () => {
    const web = '![x](https://example.com/a.png)';
    expect(takeFiles(`![Kare](file:///tmp/a%20b.png) ${web}`)).toEqual({ files: [{ file: '/tmp/a b.png', host: undefined, caption: 'Kare' }], text: `  ${web}` });
    expect(takeFiles(undefined)).toEqual({ files: [], text: '' });
  });
});
