import path from 'node:path';
import { getClaudeAuthStatus } from './adapter.js';
import { detectClaudeInstallation } from './installer.js';
import { createLeftoverGuard, createRemoteControl, createRemoteControlSettingFile } from './remote-control.js';

export const createManagedRemoteControl = ({ dataDir, accounts, readSettings }) => createRemoteControl({
  setting: createRemoteControlSettingFile(path.join(dataDir, 'claude-remote-control.json')),
  leftover: createLeftoverGuard(path.join(dataDir, 'claude-remote-control.pid')),
  accounts,
  readSettings,
  detect: () => detectClaudeInstallation(),
  authStatus: (options) => getClaudeAuthStatus(options),
});
