/**
 * Who may approve a Vega permission on this device, and how they prove it:
 * Face ID in the iOS app, Touch ID through the desktop app's main process,
 * Touch ID through the browser's platform authenticator (WebAuthn), or a
 * plain click where none of them is there. The server cannot verify any of
 * these (§8.1a/6): it is a gate on this client, as the on-screen button was.
 */

import { canUseElectronDesktopIPC, invokeDesktop, isDesktopLocalOriginActive } from '@/lib/desktop';
import { authenticateCritical, hasNativeCriticalAuth } from '@/lib/nativeVega';
import { isMacOS } from '@/lib/utils';

export type VegaOwnerCheck = 'faceid' | 'touchid' | 'webauthn' | 'click';
/** `unavailable`: the check went away (no passcode, Touch ID turned off); the sheet falls back to a click. */
type VegaOwnerResult = 'confirmed' | 'denied' | 'unavailable';

const CREDENTIAL_KEY = 'openchamber.vega.approvalCredential';
const WEBAUTHN_TIMEOUT_MS = 60_000;

const randomBytes = (length: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(length));

const toBase64Url = (buffer: ArrayBuffer): string => (
  btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
);

const fromBase64Url = (value: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

const canUseDesktopTouchId = async (): Promise<boolean> => {
  if (!canUseElectronDesktopIPC() || !isDesktopLocalOriginActive()) return false;
  return invokeDesktop<boolean>('desktop_vega_touch_id_available').then((available) => available === true, () => false);
};

const canUseWebAuthn = async (): Promise<boolean> => {
  if (!isMacOS() || !window.isSecureContext || !('PublicKeyCredential' in window)) return false;
  return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
};

export const detectOwnerCheck = async (): Promise<VegaOwnerCheck> => {
  if (hasNativeCriticalAuth()) return 'faceid';
  if (await canUseDesktopTouchId()) return 'touchid';
  if (await canUseWebAuthn()) return 'webauthn';
  return 'click';
};

/** The first approval on an origin registers a device-bound credential; later ones assert it. */
const verifyWithWebAuthn = async (): Promise<boolean> => {
  const stored = localStorage.getItem(CREDENTIAL_KEY);
  if (stored) {
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        allowCredentials: [{ type: 'public-key', id: fromBase64Url(stored), transports: ['internal'] }],
        userVerification: 'required',
        timeout: WEBAUTHN_TIMEOUT_MS,
      },
    });
    return assertion !== null;
  }
  const credential = await navigator.credentials.create({
    publicKey: {
      rp: { name: 'OpenChamber Vega' },
      user: { id: randomBytes(16), name: 'vega-approval', displayName: 'Vega' },
      challenge: randomBytes(32),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: WEBAUTHN_TIMEOUT_MS,
    },
  });
  if (!(credential instanceof PublicKeyCredential)) return false;
  localStorage.setItem(CREDENTIAL_KEY, toBase64Url(credential.rawId));
  return true;
};

/** `click` confirms at once: the click that called it is the approval. */
export const verifyOwner = async (check: VegaOwnerCheck, reason: string): Promise<VegaOwnerResult> => {
  switch (check) {
    case 'faceid':
      return authenticateCritical(reason);
    case 'touchid': {
      const result = await invokeDesktop<string>('desktop_vega_touch_id', { reason }).catch(() => 'denied');
      return result === 'confirmed' || result === 'unavailable' ? result : 'denied';
    }
    case 'webauthn':
      return (await verifyWithWebAuthn().catch(() => false)) ? 'confirmed' : 'denied';
    case 'click':
      return 'confirmed';
  }
};
