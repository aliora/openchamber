import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';

import { toDisplayState } from './vega-display';
import { VegaStatusDot } from './VegaStatus';
import { useVegaSessionStore } from './useVegaSession';

/**
 * The fixed Vega row above the session list, apart from the sessions. It
 * toggles the Vega view; the dot shows Vega's state while it is connected.
 * The phone opens its own surface through `onOpen`.
 */
export const VegaSidebarEntry: React.FC<{ onOpen?: () => void; className?: string }> = ({ onOpen, className }) => {
  const enabled = useUIStore((state) => state.vegaEnabled);
  const open = useUIStore((state) => state.isVegaOpen);
  const connection = useVegaSessionStore((state) => state.connection);
  const voiceState = useVegaSessionStore((state) => state.voiceState);
  if (!enabled) return null;

  return (
    <button
      type="button"
      aria-pressed={open}
      onClick={onOpen ?? (() => useUIStore.getState().setVegaOpen(!open))}
      className={cn(
        'flex h-8 w-full shrink-0 items-center gap-2 rounded-md px-2 text-start typography-ui-label',
        open ? 'bg-interactive-selection text-interactive-selection-foreground' : 'text-foreground hover:bg-interactive-hover',
        className,
      )}
    >
      <Icon name="voiceprint" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate font-medium">Vega</span>
      {connection === 'open' ? <VegaStatusDot state={toDisplayState(connection, voiceState)} /> : null}
    </button>
  );
};
