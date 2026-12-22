import { describe, expect, test } from 'bun:test';

import { hostDraftFrom, hostPatchFrom } from './vega-config-api';

const saved = { id: 'pi5', label: 'Pi 5', url: 'http://pi5.test:3000', readRoots: ['/home/pi', '/srv'], token: { set: true, last4: '5678' } };

describe('Vega host form', () => {
  test('starts from what is saved with an empty token field: the token never comes back', () => {
    expect(hostDraftFrom(saved)).toEqual({ id: 'pi5', label: 'Pi 5', url: 'http://pi5.test:3000', readRoots: '/home/pi\n/srv', token: '', clearToken: false });
    expect(hostDraftFrom({ ...saved, label: 'pi5' }).label).toBe('');
  });

  test('leaves a blank token out so the server keeps the stored one', () => {
    expect(hostPatchFrom(hostDraftFrom(saved))).toEqual({ id: 'pi5', label: 'Pi 5', url: 'http://pi5.test:3000', readRoots: ['/home/pi', '/srv'] });
  });

  test('sends a typed token, or null when the user removed it', () => {
    expect(hostPatchFrom({ ...hostDraftFrom(saved), token: ' new-token ' }).token).toBe('new-token');
    expect(hostPatchFrom({ ...hostDraftFrom(saved), clearToken: true })).toMatchObject({ clearToken: true });
    expect(hostPatchFrom({ ...hostDraftFrom(saved), clearToken: true }).token).toBeUndefined();
  });

  test('drops empty lines and an empty name', () => {
    expect(hostPatchFrom({ id: ' msi ', label: ' ', url: 'http://msi.test ', readRoots: '\n \n', token: '', clearToken: false })).toEqual({ id: 'msi', url: 'http://msi.test' });
  });
});
