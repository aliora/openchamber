import os from 'node:os';
import { AccountError } from '../accounts.js';
import { RemoteControlError, trustFolder } from './remote-control.js';

const BASE = '/api/engines/claude/remote-control';

export const registerRemoteControlRoutes = (app, { remoteControl, accounts, homeDir = os.homedir() }) => {
  const route = (handler) => async (req, res) => {
    try { return res.json(await handler(req)); }
    catch (error) {
      const known = error instanceof RemoteControlError || error instanceof AccountError;
      return res.status(known ? error.status : 500).json({ error: error.message });
    }
  };
  const pick = (body = {}) => Object.fromEntries(['enabled', 'accountId', 'directory'].filter((key) => Object.hasOwn(body, key)).map((key) => [key, body[key]]));

  app.get(BASE, route(() => remoteControl.describe()));
  app.put(BASE, route((req) => remoteControl.update(pick(req.body))));
  app.post(`${BASE}/restart`, route(() => remoteControl.restart()));
  app.post(`${BASE}/trust-folder`, route(async () => {
    const { accountId, effectiveDirectory } = remoteControl.describe();
    if (!effectiveDirectory) throw new RemoteControlError('Remote Control has no folder yet. Turn it on first.', 409);
    const configDir = accounts.environment('claude', accountId).CLAUDE_CONFIG_DIR ?? homeDir;
    trustFolder({ configDir, directory: effectiveDirectory, homeDir });
    return remoteControl.restart();
  }));
};
