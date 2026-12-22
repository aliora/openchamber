import { describeKeyClient, logKeyChanges } from '../tts/key-audit.js';
import { hasInternalCredential } from '../ui-auth/internal-credential.js';
import { createGeminiLiveSession } from './gemini-live.js';
import { describeVegaConfig, previewVoice, testGemini, testHost, updateVegaConfig } from './config.js';
import { KEY_REJECTED_PATTERN } from './errors.js';
import { maskSecrets } from './secret-mask.js';
import { readVegaSettings } from './settings.js';

const PUBLIC_SCOPES = new Set(['tunnel', 'unknown-public']);

/**
 * Settings › Vega: the Gemini key and the remote hosts, which live outside settings.json. `/api` already requires a
 * signed-in session or a paired device; changing or trying them is further closed to Vega's own loopback credential,
 * so nothing Vega says can reach them, and to a shared tunnel link.
 */
export function registerVegaConfigRoutes(app, {
  express,
  dataDir,
  readSettingsFromDiskMigrated,
  tunnelAuthController,
  uiAuthController,
  getVegaRuntime,
  env = process.env,
  createGemini = createGeminiLiveSession,
  fetchImpl = fetch,
}) {
  const isOwner = (req) => !hasInternalCredential(req) && !PUBLIC_SCOPES.has(tunnelAuthController?.classifyRequestScope?.(req));
  const ownerOnly = (req, res, next) => (isOwner(req) ? next() : res.status(403).json({ error: 'Only the owner changes Vega settings' }));
  const vegaSettings = async () => readVegaSettings(await readSettingsFromDiskMigrated());
  const describe = async () => describeVegaConfig({ dataDir, endpoint: (await vegaSettings()).geminiEndpoint, env });
  const failed = (res, status, error) => res.status(status).json({ error: maskSecrets(error?.message ?? String(error)) });
  // A key Google refuses is never saved; a test that fails for another reason (offline, timeout) does not block saving.
  const checkKey = async (candidate) => {
    const result = await testGemini({ settings: await vegaSettings(), env, createGemini, geminiUrl: env.VEGA_GEMINI_URL || undefined, candidate });
    if (!result.ok && KEY_REJECTED_PATTERN.test(result.error)) throw Object.assign(new Error(result.error), { keyRejected: true });
  };

  app.get('/api/vega/config', async (req, res) => {
    try {
      const config = await describe();
      // Host addresses and readable folders map the owner's network; only the owner here sees them.
      res.json(isOwner(req) ? config : { ...config, hosts: [] });
    } catch (error) {
      failed(res, 500, error);
    }
  });

  app.put('/api/vega/config', ownerOnly, express.json({ limit: '64kb' }), async (req, res) => {
    let result;
    try {
      result = await updateVegaConfig({ dataDir, body: req.body, checkKey });
    } catch (error) {
      if (error.keyRejected) return res.status(400).json({ error: maskSecrets(error.message), keyRejected: true });
      return failed(res, 400, error.issues ? new Error('Invalid Vega settings') : error);
    }
    const { keyChanges, ...answer } = result;
    logKeyChanges(keyChanges, await describeKeyClient(req, res, { tunnelAuthController, uiAuthController }));
    try {
      res.json({ ...(await describe()), ...answer });
    } catch (error) {
      failed(res, 500, error);
    }
  });

  app.post('/api/vega/config/test', ownerOnly, express.json({ limit: '4kb' }), async (req, res) => {
    try {
      const target = req.body?.target;
      if (target === 'gemini') {
        return res.json(await testGemini({ settings: await vegaSettings(), env, createGemini, geminiUrl: env.VEGA_GEMINI_URL || undefined }));
      }
      if (target === 'host' && typeof req.body.hostId === 'string') {
        return res.json(await testHost({ dataDir, hostId: req.body.hostId, fetchImpl }));
      }
      res.status(400).json({ error: 'target must be gemini or host' });
    } catch (error) {
      failed(res, 500, error);
    }
  });

  app.post('/api/vega/config/voice-preview', ownerOnly, express.json({ limit: '1kb' }), async (req, res) => {
    try {
      const result = await previewVoice({
        settings: await vegaSettings(),
        voice: req.body?.voice,
        env,
        createGemini,
        geminiUrl: env.VEGA_GEMINI_URL || undefined,
      });
      if (!result.ok) return res.status(502).json({ error: result.error });
      res.type('audio/wav').send(result.wav);
    } catch (error) {
      failed(res, 500, error);
    }
  });

  app.post('/api/vega/reconnect', ownerOnly, async (_req, res) => {
    try {
      await getVegaRuntime()?.restart();
      res.json({ ok: true });
    } catch (error) {
      failed(res, 500, error);
    }
  });
}
