/**
 * Native hooks of Vega's call mode in the iOS app: the call audio session
 * (playAndRecord + voiceChat, which also keeps the app running in the
 * background) and the device-owner check (Face ID / passcode) before a
 * critical approval. They live in the app-local `Vega` plugin
 * (packages/mobile/ios/App/App/VegaPlugin.swift). Every other runtime has
 * no such plugin: the audio calls do nothing and approvals are confirmed on
 * screen.
 */

import { registerPlugin } from '@capacitor/core';
import { z } from 'zod';

import { getClientPlatform } from '@/lib/platform';

interface VegaPlugin {
  startCallAudio(): Promise<void>;
  stopCallAudio(): Promise<void>;
  authenticate(options: { reason: string }): Promise<{ status?: string }>;
}

const Vega = registerPlugin<VegaPlugin>('Vega');

const authResultSchema = z.object({ status: z.enum(['confirmed', 'denied', 'unavailable']) });

type CriticalAuthResult = z.infer<typeof authResultSchema>['status'];

const isIosApp = (): boolean => getClientPlatform() === 'ios';

/** Whether `authenticateCritical` asks the device owner (Face ID / passcode). */
export const hasNativeCriticalAuth = isIosApp;

export const startCallAudioSession = async (): Promise<void> => {
  if (!isIosApp()) return;
  await Vega.startCallAudio().catch(() => undefined);
};

export const stopCallAudioSession = async (): Promise<void> => {
  if (!isIosApp()) return;
  await Vega.stopCallAudio().catch(() => undefined);
};

/**
 * `confirmed` only after the device owner passed the check. `unavailable`
 * where nothing can ask (no plugin, or a device without a passcode): the
 * caller confirms on screen instead.
 */
export const authenticateCritical = async (reason: string): Promise<CriticalAuthResult> => {
  if (!isIosApp()) return 'unavailable';
  const result = authResultSchema.safeParse(await Vega.authenticate({ reason }).catch(() => null));
  return result.success ? result.data.status : 'denied';
};
