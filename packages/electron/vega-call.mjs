export const VEGA_CALL_DOCK_BADGE = '🎙';

/**
 * The windows whose Vega conversation has the microphone open. While one is on,
 * App Nap is held off so a hidden window does not stutter the audio.
 */
export const createVegaCalls = ({ powerSaveBlocker, show }) => {
  const windowIds = new Set();
  let blockerId = null;
  const apply = () => {
    const active = windowIds.size > 0;
    if (active && blockerId === null) {
      blockerId = powerSaveBlocker.start('prevent-app-suspension');
    } else if (!active && blockerId !== null) {
      powerSaveBlocker.stop(blockerId);
      blockerId = null;
    }
    show(active);
  };
  const update = (change) => {
    const wasActive = windowIds.size > 0;
    change();
    if (wasActive !== windowIds.size > 0) apply();
  };
  const reset = (windowId) => update(() => windowIds.delete(windowId));
  return {
    set: (windowId, active) => update(() => (active ? windowIds.add(windowId) : windowIds.delete(windowId))),
    reset,
    resetAll: () => update(() => windowIds.clear()),
    // A reload, a navigation or a crashed renderer drops the page that reported
    // the call without it ever saying the call ended.
    watchPage: (windowId, contents) => {
      contents.on('did-navigate', () => reset(windowId));
      contents.on('render-process-gone', () => reset(windowId));
    },
    has: (windowId) => windowIds.has(windowId),
    ids: () => [...windowIds],
    get active() {
      return windowIds.size > 0;
    },
  };
};

export const vegaCallDockMenuItems = (active, label) => (active ? [{ id: 'end-vega-call', label }] : []);

/** A permission waiting on a hidden window brings it forward; on a visible one in the background it only bounces the Dock. */
export const vegaAttentionAction = ({ visible, minimized, focused }) => {
  if (!visible || minimized) return 'reveal';
  return focused ? 'none' : 'bounce';
};
