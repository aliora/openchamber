import { create } from 'zustand';

import type { SessionRowOrderEntry } from '@/components/session/sidebar/sessions/sessionRowOrder';

interface SessionMultiSelectState {
  enabled: boolean;
  /** The Archive page selects in its own list; it and the sidebar never select at once. */
  archiveEnabled: boolean;
  selectedIds: Set<string>;
  /** The project every selected session belongs to; null once the selection spans several. */
  scopeKey: string | null;
  anchorId: string | null;
  anchorRowKey: string | null;
}

interface SessionMultiSelectActions {
  enable: () => void;
  disable: () => void;
  toggleMode: () => void;
  toggleArchiveMode: () => void;
  toggleSelected: (id: string, scope: string | null, descendants?: string[], rowKey?: string) => void;
  setRange: (fromRowKey: string | null, toRowKey: string, entries: readonly SessionRowOrderEntry[], descendantIds: readonly string[], scope: string | null, descendantsById?: Map<string, string[]>) => void;
  replaceAll: (ids: string[], scope: string | null) => void;
  clear: () => void;
  removeMany: (ids: string[]) => void;
}

type SessionMultiSelectStore = SessionMultiSelectState & SessionMultiSelectActions;

const emptySelection = () => ({
  enabled: false,
  archiveEnabled: false,
  selectedIds: new Set<string>(),
  scopeKey: null,
  anchorId: null,
  anchorRowKey: null,
});

const expandWithDescendants = (ids: Iterable<string>, descendantsById?: Map<string, string[]>): string[] => {
  if (!descendantsById) {
    return Array.from(ids);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
    const descendants = descendantsById.get(id);
    if (!descendants) continue;
    for (const d of descendants) {
      if (!seen.has(d)) {
        seen.add(d);
        out.push(d);
      }
    }
  }
  return out;
};

const mergeScope = (state: SessionMultiSelectState, scope: string | null): string | null => (
  state.selectedIds.size === 0 || state.scopeKey === scope ? scope : null
);

export const useSessionMultiSelectStore = create<SessionMultiSelectStore>()((set, get) => ({
  ...emptySelection(),

  enable: () => {
    if (get().enabled) return;
    set({ ...emptySelection(), enabled: true });
  },

  disable: () => {
    set(emptySelection());
  },

  toggleMode: () => {
    set((state) => ({ ...emptySelection(), enabled: !state.enabled }));
  },

  toggleArchiveMode: () => {
    set((state) => ({ ...emptySelection(), archiveEnabled: !state.archiveEnabled }));
  },

  toggleSelected: (id, scope, descendants, rowKey) => {
    const state = get();
    const nextIds = new Set(state.selectedIds);
    const nextScope = mergeScope(state, scope);
    let nextAnchor = state.anchorId;
    let nextAnchorRowKey = state.anchorRowKey;

    const toToggle = descendants && descendants.length > 0 ? [id, ...descendants] : [id];
    const isCurrentlySelected = nextIds.has(id);
    if (isCurrentlySelected) {
      for (const targetId of toToggle) {
        nextIds.delete(targetId);
      }
      if (nextAnchor === id) {
        nextAnchor = null;
        nextAnchorRowKey = null;
      }
    } else {
      for (const targetId of toToggle) {
        nextIds.add(targetId);
      }
      nextAnchor = id;
      nextAnchorRowKey = rowKey ?? id;
    }

    if (nextIds.size === 0) {
      set({ selectedIds: nextIds, scopeKey: null, anchorId: null, anchorRowKey: null });
    } else {
      set({ selectedIds: nextIds, scopeKey: nextScope, anchorId: nextAnchor, anchorRowKey: nextAnchorRowKey });
    }
  },

  setRange: (fromRowKey, toRowKey, entries, descendantIds, scope, descendantsById) => {
    const state = get();
    const scopedEntries = scope ? entries.filter((entry) => entry.scopeKey === scope) : [...entries];
    if (scopedEntries.length === 0) return;
    const effectiveFrom = fromRowKey && scopedEntries.some((entry) => entry.rowKey === fromRowKey)
      ? fromRowKey
      : toRowKey;
    if (!effectiveFrom) return;
    const start = scopedEntries.findIndex((entry) => entry.rowKey === effectiveFrom);
    const end = scopedEntries.findIndex((entry) => entry.rowKey === toRowKey);
    if (start < 0 || end < 0) return;
    const [lo, hi] = start <= end ? [start, end] : [end, start];
    const sliceEntries = scopedEntries.slice(lo, hi + 1);
    const slice = sliceEntries.flatMap((entry) => {
      const range = entry.descendantRange;
      return range ? [entry.id, ...descendantIds.slice(range[0], range[1])] : [entry.id];
    });
    const expanded = expandWithDescendants(slice, descendantsById);

    const baseIds = new Set(state.selectedIds);
    for (const id of expanded) {
      baseIds.add(id);
    }

    set({
      selectedIds: baseIds,
      scopeKey: mergeScope(state, scope),
      anchorId: scopedEntries[start]?.id ?? state.anchorId,
      anchorRowKey: effectiveFrom,
    });
  },

  replaceAll: (ids, scope) => {
    if (ids.length === 0) {
      set({ selectedIds: new Set(), scopeKey: null, anchorId: null, anchorRowKey: null });
      return;
    }
    set({ selectedIds: new Set(ids), scopeKey: scope, anchorId: ids[0] ?? null, anchorRowKey: null });
  },

  clear: () => {
    set({ selectedIds: new Set(), scopeKey: null, anchorId: null, anchorRowKey: null });
  },

  removeMany: (ids) => {
    const state = get();
    if (state.selectedIds.size === 0 || ids.length === 0) return;
    const next = new Set(state.selectedIds);
    for (const id of ids) {
      next.delete(id);
    }
    if (next.size === state.selectedIds.size) return;
    if (next.size === 0) {
      set({ selectedIds: next, scopeKey: null, anchorId: null, anchorRowKey: null });
    } else {
      set({ selectedIds: next });
    }
  },
}));
