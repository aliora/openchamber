import { describe, expect, it } from 'vitest';

import { describeMedia, textProblem, typeOf } from './media-info.js';

const read = (body) => async (offset, length) => body.subarray(offset, offset + length);
const describeBytes = (name, body) => describeMedia({ name, size: body.length, read: read(body) });

const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};
const movieHeader = () => {
  const body = Buffer.alloc(100);
  body.writeUInt32BE(600, 12);
  body.writeUInt32BE(1500, 16);
  return box('mvhd', body);
};
/** The header of a track, turned a quarter when `turned`, as a phone held upright writes it. */
const trackHeader = (width, height, turned) => {
  const body = Buffer.alloc(84);
  const matrix = turned ? [0, 0x10000, 0, -0x10000, 0, 0, 0, 0, 0x40000000] : [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
  matrix.forEach((value, index) => body.writeInt32BE(value, 40 + index * 4));
  body.writeUInt32BE(width * 65536, 76);
  body.writeUInt32BE(height * 65536, 80);
  return box('tkhd', body);
};

describe('media info', () => {
  it('knows a file by its ending', () => {
    expect(typeOf('a.PNG')).toMatchObject({ kind: 'image', mime: 'image/png' });
    expect(typeOf('a.pdf')).toMatchObject({ kind: 'file', mime: 'application/pdf' });
    expect(typeOf('a.xyz')).toMatchObject({ kind: 'file', mime: 'application/octet-stream' });
  });

  it('reads the length and the upright size of a clip whose index comes last', async () => {
    const clip = (turned) => Buffer.concat([box('ftyp', Buffer.from('isom')), box('mdat', Buffer.alloc(5000)), box('moov', movieHeader(), box('trak', trackHeader(1920, 1080, turned)))]);
    expect(await describeBytes('a.mp4', clip(false))).toMatchObject({ kind: 'video', width: 1920, height: 1080, duration: 2.5 });
    expect(await describeBytes('a.mov', clip(true))).toMatchObject({ width: 1080, height: 1920 });
  });

  it('reads the length of an MP3 with and without a frame count', async () => {
    const tag = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 1, 0, ...Buffer.alloc(128)]);
    const frame = Buffer.alloc(8000);
    frame.writeUInt32BE(0xfffb5000, 0); // 64 kbit/s, 44100 Hz, stereo
    expect(await describeBytes('a.mp3', Buffer.concat([tag, frame]))).toMatchObject({ kind: 'audio', duration: 1 });
    frame.write('Xing', 36, 'latin1');
    frame.writeUInt32BE(1, 40);
    frame.writeUInt32BE(383, 44);
    expect(await describeBytes('a.mp3', Buffer.concat([tag, frame]))).toMatchObject({ duration: 10 });
    expect(await describeBytes('a.mp3', Buffer.from('no sound'))).toEqual({ kind: 'audio', mime: 'audio/mpeg' });
  });

  it('reads the size of a GIF and leaves a broken picture without one', async () => {
    const gif = Buffer.from('GIF89a\x40\x01\xf0\x00\x00\x00\x00', 'latin1');
    expect(await describeBytes('a.gif', gif)).toMatchObject({ width: 320, height: 240 });
    const broken = await describeBytes('a.png', Buffer.from('not a picture'));
    expect(broken).toMatchObject({ kind: 'image' });
    expect(broken.width).toBeUndefined();
  });

  it('refuses text with a key and leaves pictures alone', async () => {
    const body = Buffer.from(`token ghp_${'a1B2'.repeat(9)}`);
    expect(await textProblem({ name: 'a.txt', size: body.length, read: read(body) })).toBeTruthy();
    expect(await textProblem({ name: 'a.png', size: body.length, read: read(body) })).toBeFalsy();
    expect(await textProblem({ name: 'a.csv', size: 3, read: read(Buffer.from('a,b')) })).toBeFalsy();
  });
});
