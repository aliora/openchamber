import { describe, expect, test } from 'bun:test';

import { base64ToBytes, bytesToBase64, nativeRequestHeaders } from './nativeVegaScreen';

describe('native Vega bridge frames', () => {
  test('audio survives the base64 round trip across the bridge', () => {
    const pcm = new Int16Array([0, 1, -1, 32767, -32768, 1234]);
    const bytes = new Uint8Array(pcm.buffer);
    const back = base64ToBytes(bytesToBase64(bytes));
    expect(Array.from(new Int16Array(back.buffer))).toEqual(Array.from(pcm));
  });

  test('a frame larger than one conversion chunk stays intact', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, index) => index % 251);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });
});

describe('nativeRequestHeaders', () => {
  test('adds the bearer token to the runtime headers', () => {
    expect(nativeRequestHeaders({ 'CF-Access-Client-Id': 'id' }, 'secret')).toEqual({
      'CF-Access-Client-Id': 'id',
      Authorization: 'Bearer secret',
    });
  });

  test('sends no authorization header without a token', () => {
    expect(nativeRequestHeaders({}, '')).toEqual({});
  });
});
