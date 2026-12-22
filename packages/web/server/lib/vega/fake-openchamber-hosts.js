import { vi } from 'vitest';

import { asksBeforeTools } from './hosts.js';

export const NOW = Date.parse('2026-12-20T23:30:00Z');
export const MSI_DIR = 'C:/Users/dev/Documents/agentdocs';

export const ashboundForm = () => ({
  id: 'form-1',
  sessionID: 'ash-0680019f',
  title: '',
  fields: [
    {
      key: 'q0',
      title: 'L2 master',
      description: 'L2 entegrasyonu hazır. Master\'a alayım mı?',
      type: 'string',
      required: true,
      custom: true,
      options: [
        { value: "Master'a al ve push'la (Önerilen)", label: "Master'a al ve push'la (Önerilen)" },
        { value: 'Dalda bekletelim', label: 'Dalda bekletelim' },
      ],
    },
    {
      key: 'q1',
      title: 'Sıradaki',
      description: 'Hangilerine sırayla oturum açayım?',
      type: 'multiselect',
      required: true,
      custom: true,
      options: [
        { value: 'Cadı dövüşü incelemesi', label: 'Cadı dövüşü incelemesi' },
        { value: 'L2 görsel 2. tur', label: 'L2 görsel 2. tur' },
        { value: 'enemy.gd:4541 hatası', label: 'enemy.gd:4541 hatası' },
      ],
    },
    {
      key: 'q2',
      title: 'l2-int-base',
      description: 'Geçici worktree kaldırılsın mı?',
      type: 'string',
      required: true,
      custom: false,
      options: [
        { value: 'Kaldır', label: 'Kaldır' },
        { value: 'Dursun', label: 'Dursun' },
      ],
    },
  ],
});

/** Hosts answering like OpenChamber servers do: the session summary, pending forms and permissions, control actions. */
const ENGINE_CONTROLS = [{ engine: 'claude', providerID: 'anthropic', defaultPermissionMode: 'auto', permissionModes: [{ id: 'manual', tier: 'ask' }, { id: 'dontAsk', tier: 'ask' }, { id: 'auto', tier: 'auto' }, { id: 'bypassPermissions', tier: 'full' }] }];

export const fakeOpenChamberHosts = ({ forms = { msi: [ashboundForm()] }, permissions = {}, settings, tasks, modes = {} } = {}) => {
  const summaries = {
    local: {
      projects: [{ id: 'p-vault', label: 'Obsidian' }],
      sessions: [
        { id: 'mac-11111111', title: 'Vega G11 · OpenChamber yönetimi', directory: '/Users/p/Obsidian', state: 'running', projectId: 'p-vault', updatedAt: NOW - 60_000 },
        { id: 'mgr-1', title: 'Vega Yönetici', directory: '/Users/p/Obsidian', state: 'idle', projectId: 'p-vault', updatedAt: NOW - 3_600_000 },
        { id: 'sub-1', title: 'Gece raporu', directory: '/Users/p/Obsidian', state: 'running', parentID: 'mac-11111111', updatedAt: NOW },
      ],
    },
    msi: {
      projects: [],
      sessions: [
        { id: 'ash-0680019f', title: 'Ashbound Görev Listesi', directory: MSI_DIR, state: 'waiting-input', projectId: null, updatedAt: NOW - 120_000 },
        { id: 'ash-22222222', title: 'Ashbound boss tasarımı', directory: MSI_DIR, state: 'idle', projectId: null, updatedAt: NOW - 86_400_000 },
      ],
    },
    pi5: { projects: [], sessions: [] },
  };
  const state = {
    settings: settings ?? {
      themeId: 'dark',
      nativeNotificationsEnabled: true,
      vegaSilenceTimeoutSec: 60,
      vegaCriticalPatterns: [],
      managedRemoteTunnelMode: 'off',
      terminalShell: '/bin/zsh',
      opencodeBinary: '/opt/homebrew/bin/opencode',
      responseStyleCustomInstructions: '',
      showDeletionDialog: true,
    },
  };
  const labels = { local: 'Mac', msi: 'MSI', pi5: 'Pi5' };
  const scheduled = tasks ?? {
    local: [
      {
        id: 'loop:project:bist-rapor',
        name: 'bist-rapor',
        enabled: false,
        schedule: { kind: 'cron', cron: '10 19 * * 1-5' },
        execution: { providerID: 'anthropic', permissionMode: 'manual', prompt: 'BIST kapanış raporunu yaz' },
        state: { lastStatus: 'idle' },
      },
      {
        id: 'daily-digest',
        name: 'Günlük özet',
        enabled: true,
        schedule: { kind: 'cron', cron: '0 9 * * *' },
        execution: { providerID: 'anthropic', permissionMode: 'manual', prompt: 'Dünkü işleri özetle' },
        state: { lastRunAt: NOW - 7_200_000, nextRunAt: NOW + 3_600_000, lastStatus: 'success' },
      },
    ],
  };
  return {
    summaries,
    state,
    list: () => Object.entries(labels).map(([id, label]) => ({ id, label, online: true })),
    has: (id) => id in labels,
    labelOf: (id) => labels[id],
    sessionAsks: vi.fn(async (hostId, sessionId) => {
      if (modes[sessionId] === null) throw new Error('session read refused');
      return asksBeforeTools(ENGINE_CONTROLS[0], modes[sessionId] ?? 'manual');
    }),
    getJson: vi.fn(async (hostId, route) => {
      const url = new URL(route, 'http://host');
      if (url.pathname === '/api/sessions/summary') return summaries[hostId];
      const directory = url.searchParams.get('directory');
      const own = (list) => (list ?? []).filter((item) => summaries[hostId].sessions.some((session) => session.id === item.sessionID && session.directory === directory));
      if (url.pathname === '/api/form') return { data: own(forms[hostId]) };
      if (url.pathname === '/api/permission/request') return { data: own(permissions[hostId]) };
      if (url.pathname === '/api/config/settings') return { ...state.settings };
      if (url.pathname === '/api/engines/controls') return { data: ENGINE_CONTROLS };
      throw new Error(`unexpected GET ${route}`);
    }),
    putSettings: vi.fn(async (hostId, patch) => {
      Object.assign(state.settings, patch);
      return { ...state.settings };
    }),
    execute: vi.fn(async (hostId, action, input = {}) => {
      if (action === 'session.messages') return { messages: [{ text: 'L2 hazır, 5561/5571 test geçti. token=abc123 ile push edeceğim.' }] };
      if (action === 'projects.list') return { projects: hostId === 'local' ? [{ id: 'p-vault', label: 'Obsidian', path: '/Users/p/Obsidian' }] : [] };
      if (action === 'schedule.list') return { tasks: scheduled[hostId] ?? [] };
      if (action === 'schedule.toggle') {
        const task = scheduled[hostId].find((entry) => entry.id === input.taskId);
        task.enabled = !input.disabled;
        return { task, enabled: task.enabled };
      }
      return {};
    }),
    replyForm: vi.fn(async (hostId, sessionId, formId) => {
      forms[hostId] = (forms[hostId] ?? []).filter((form) => form.id !== formId);
      const session = summaries[hostId].sessions.find((entry) => entry.id === sessionId);
      session.state = 'running';
      return null;
    }),
    replyPermission: vi.fn(async () => null),
  };
};
