import { describe, expect, test } from 'bun:test';

import { afterOwnerCheck, approveIconName, approveLabelKey } from './vega-approval-flow';

describe('vega approval flow', () => {
  test('a confirmed biometric check approves as faceid, a click as button', () => {
    expect(afterOwnerCheck('touchid', 'confirmed', false)).toEqual({ phase: 'approved', method: 'faceid' });
    expect(afterOwnerCheck('webauthn', 'confirmed', true)).toEqual({ phase: 'approved', method: 'faceid' });
    expect(afterOwnerCheck('faceid', 'confirmed', true)).toEqual({ phase: 'approved', method: 'faceid' });
    expect(afterOwnerCheck('click', 'confirmed', false)).toEqual({ phase: 'approved', method: 'button' });
  });

  test('a cancelled Touch ID leaves the dialog open with the same check', () => {
    expect(afterOwnerCheck('touchid', 'denied', false)).toEqual({ phase: 'idle', check: 'touchid' });
    expect(afterOwnerCheck('touchid', 'denied', true)).toEqual({ phase: 'idle', check: 'touchid' });
  });

  test('a check that went away falls back to a click, never approving by itself', () => {
    expect(afterOwnerCheck('touchid', 'unavailable', false)).toEqual({ phase: 'idle', check: 'click' });
    expect(afterOwnerCheck('touchid', 'unavailable', true)).toEqual({ phase: 'idle', check: 'click' });
    expect(afterOwnerCheck('faceid', 'unavailable', false)).toEqual({ phase: 'idle', check: 'click' });
  });

  test('an irreversible action without Face ID or a passcode is locked', () => {
    expect(afterOwnerCheck('faceid', 'unavailable', true)).toEqual({ phase: 'locked', check: 'faceid' });
  });

  test('the approve button names the check it will ask for', () => {
    expect(approveLabelKey('touchid')).toBe('vega.sheet.touchId');
    expect(approveLabelKey('webauthn')).toBe('vega.sheet.touchId');
    expect(approveLabelKey('faceid')).toBe('vega.sheet.faceId');
    expect(approveLabelKey('click')).toBe('vega.pending.approve');
    expect(approveLabelKey(null)).toBe('vega.pending.approve');
  });

  test('the approve button shows the check it asks for, a spinner while waiting and a lock when locked', () => {
    expect(approveIconName('touchid', 'idle')).toBe('fingerprint');
    expect(approveIconName('webauthn', 'idle')).toBe('fingerprint');
    expect(approveIconName('faceid', 'idle')).toBe('scan-2');
    expect(approveIconName('click', 'idle')).toBeNull();
    expect(approveIconName(null, 'idle')).toBeNull();
    expect(approveIconName('touchid', 'verifying')).toBe('loader');
    expect(approveIconName('faceid', 'locked')).toBe('lock');
  });
});
