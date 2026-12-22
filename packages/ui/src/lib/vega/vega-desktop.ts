import { canUseElectronDesktopIPC, invokeDesktop, isDesktopLocalOriginActive } from '@/lib/desktop';

/** Sent by the desktop app's Dock menu ("End Vega Call"). */
export const VEGA_END_CALL_EVENT = 'openchamber:vega-end-call';

const invokeLocalDesktop = (command: string, args?: Record<string, unknown>): void => {
  if (!canUseElectronDesktopIPC() || !isDesktopLocalOriginActive()) return;
  void invokeDesktop(command, args).catch(() => undefined);
};

/** During a call, muted or not, the desktop app keeps the window alive when closed and shows the call in the Dock. */
export const reportVegaCall = (active: boolean): void => invokeLocalDesktop('desktop_vega_call', { active });

/** A permission waiting on a hidden window brings it forward. */
export const drawVegaAttention = (): void => invokeLocalDesktop('desktop_vega_attention');
