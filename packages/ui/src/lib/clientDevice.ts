import { z } from 'zod';
import type { Metadata } from '@/lib/opencode/model';
import { getClientPlatform, isIPadDevice } from '@/lib/platform';

/**
 * The device this client runs on, sent with every prompt written here
 * (`metadata.openchamber.origin.device`), so the agent knows where the user is.
 * The server reads it in `web/server/lib/engine/prompt-origin.js`.
 */
export type ClientDevice = {
  /** The machine's name; only the desktop app knows it. */
  name?: string;
  app: 'desktop' | 'mobile' | 'browser' | 'vscode';
  os?: 'macos' | 'windows' | 'linux' | 'ios' | 'ipados' | 'android';
};

const readOs = (): ClientDevice['os'] => {
  if (isIPadDevice()) return 'ipados';
  const userAgent = navigator.userAgent;
  if (/iPhone|iPod/i.test(userAgent)) return 'ios';
  if (/Android/i.test(userAgent)) return 'android';
  if (/Windows/i.test(userAgent)) return 'windows';
  if (/Macintosh/i.test(userAgent)) return 'macos';
  if (/Linux/i.test(userAgent)) return 'linux';
  return undefined;
};

const APP_BY_PLATFORM = {
  ios: 'mobile',
  android: 'mobile',
  vscode: 'vscode',
  desktop: 'desktop',
  web: 'browser',
} as const;

export const readClientDevice = (): ClientDevice => {
  const device: ClientDevice = { app: APP_BY_PLATFORM[getClientPlatform()] };
  const name = globalThis.window?.__OPENCHAMBER_DEVICE_NAME__;
  if (name) device.name = name;
  const os = readOs();
  if (os) device.os = os;
  return device;
};

const NamespaceSchema = z.record(z.string(), z.json()).catch({});

/** Prompt metadata with this device as the prompt's origin. */
export const withDeviceOrigin = (metadata: Metadata | undefined): Metadata => {
  const known = NamespaceSchema.parse(metadata?.openchamber);
  return { ...metadata, openchamber: { ...known, origin: { device: readClientDevice() } } };
};
