import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createPluginNotificationEmitter, registerNotificationEmitRoutes } from './emit-route.js';

const PLUGIN_TOKEN = 'Bearer plugin-token';
const UI_TOKEN = 'Bearer ui-token';

const createApp = ({ settings = { nativeNotificationsEnabled: true, notificationMode: 'hidden-only' }, now = () => 0, hasWindow = true, sendToPhones } = {}) => {
  const delivered = [];
  const app = express();
  const emitter = createPluginNotificationEmitter({
    readSettingsFromDiskMigrated: async () => settings,
    emitDesktopNotification: () => false,
    broadcastUiNotification: (payload, options) => {
      delivered.push({ payload, options });
      return hasWindow;
    },
    sendToPhones,
    now,
  });
  const routes = registerNotificationEmitRoutes(app, {
    express,
    isAgentToolRequestAuthorized: (req) => req.headers.authorization === PLUGIN_TOKEN,
    emitter,
  });
  routes.registerPluginRoute();
  // Stands in for the server's API auth gate between the two registrations.
  app.use('/api', (req, res, next) => (
    req.headers.authorization === UI_TOKEN ? next() : res.status(401).json({ error: 'UI session missing' })
  ));
  routes.registerApiRoute();
  return { app, delivered, emitter };
};

describe('POST /api/notifications/emit', () => {
  it('delivers a plugin notification without a UI session', async () => {
    const { app, delivered } = createApp();
    const response = await request(app)
      .post('/api/notifications/emit')
      .set('Authorization', PLUGIN_TOKEN)
      .send({ title: ' Build done ', body: 'Ready', sessionId: 'ses_1' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ delivered: true, desktop: false, window: true, phones: 0 });
    expect(delivered).toEqual([{
      payload: {
        title: 'Build done',
        body: 'Ready',
        tag: undefined,
        kind: 'plugin',
        sessionId: 'ses_1',
        directory: undefined,
        requireHidden: true,
        showWhenFocused: false,
      },
      options: { desktopNotificationDelivered: false },
    }]);
  });

  it('accepts an ordinary API caller and rejects an unauthenticated one', async () => {
    const { app, delivered } = createApp();
    await request(app).post('/api/notifications/emit').set('Authorization', UI_TOKEN).send({ body: 'Hi' }).expect(200);
    await request(app).post('/api/notifications/emit').send({ body: 'Hi' }).expect(401);
    await request(app).post('/api/notifications/emit').set('Authorization', 'Bearer wrong').send({ body: 'Hi' }).expect(401);
    expect(delivered.map(({ payload }) => payload.title)).toEqual(['OpenChamber']);
  });

  it('never lets a caller choose the notification kind', async () => {
    const { app, delivered } = createApp();
    await request(app)
      .post('/api/notifications/emit')
      .set('Authorization', PLUGIN_TOKEN)
      .send({ title: 'x', kind: 'opencode-restart-interrupted' })
      .expect(200);
    expect(delivered[0].payload.kind).toBe('plugin');
  });

  it('rejects empty and oversized payloads', async () => {
    const { app, delivered } = createApp();
    const post = (body) => request(app).post('/api/notifications/emit').set('Authorization', PLUGIN_TOKEN).send(body);
    await post({}).expect(400);
    await post({ title: '   ' }).expect(400);
    await post({ title: 'x'.repeat(121) }).expect(400);
    await post({ body: 'x'.repeat(501) }).expect(400);
    expect(delivered).toEqual([]);
  });

  it('limits the rate and recovers after the window', async () => {
    let clock = 0;
    const { app, delivered } = createApp({ now: () => clock });
    const post = () => request(app).post('/api/notifications/emit').set('Authorization', PLUGIN_TOKEN).send({ body: 'tick' });
    for (let index = 0; index < 10; index += 1) await post().expect(200);
    const limited = await post();
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('10');
    clock = 10_000;
    await post().expect(200);
    expect(delivered).toHaveLength(11);
  });

  it('follows the notifications setting and the always mode', async () => {
    const off = createApp({ settings: { nativeNotificationsEnabled: false } });
    const skipped = await request(off.app).post('/api/notifications/emit').set('Authorization', PLUGIN_TOKEN).send({ body: 'x' });
    expect(skipped.body).toEqual({ delivered: false, reason: 'notifications-disabled' });
    expect(off.delivered).toEqual([]);

    const always = createApp({ settings: { nativeNotificationsEnabled: true, notificationMode: 'always' } });
    await request(always.app).post('/api/notifications/emit').set('Authorization', PLUGIN_TOKEN).send({ body: 'x' }).expect(200);
    expect(always.delivered[0].payload.requireHidden).toBe(true);
    expect(always.delivered[0].payload.showWhenFocused).toBe(true);

    const focused = createApp();
    await request(focused.app).post('/api/notifications/emit').set('Authorization', PLUGIN_TOKEN).send({ body: 'x', showWhenFocused: true }).expect(200);
    expect(focused.delivered[0].payload.requireHidden).toBe(true);
    expect(focused.delivered[0].payload.showWhenFocused).toBe(true);
    await request(focused.app).post('/api/notifications/emit').set('Authorization', PLUGIN_TOKEN).send({ body: 'x', showWhenFocused: 'yes' }).expect(400);
  });
});

describe('what the emitter reports', () => {
  const NOTICE = { title: 'Build done', body: 'Ready', sessionId: 'ses_1' };

  it('says nothing received it when no window is open and no phone accepts it', async () => {
    const { emitter } = createApp({ hasWindow: false, sendToPhones: async () => ({ accepted: 0, refusals: [] }) });
    expect(await emitter.emit(NOTICE, { toPhones: true })).toEqual({
      status: 200,
      body: { delivered: false, reason: 'no-receiver', desktop: false, window: false, phones: 0 },
    });
  });

  it('counts the phones that accepted it, with no window open', async () => {
    const sendToPhones = vi.fn(async () => ({ accepted: 2, refusals: [] }));
    const { emitter } = createApp({ hasWindow: false, sendToPhones });
    const { body } = await emitter.emit(NOTICE, { toPhones: true });
    expect(body).toEqual({ delivered: true, desktop: false, window: false, phones: 2 });
    expect(sendToPhones).toHaveBeenCalledWith(expect.objectContaining(NOTICE));
  });

  it('passes on why a phone got none', async () => {
    const { emitter } = createApp({ hasWindow: false, sendToPhones: async () => ({ accepted: 0, refusals: ['410 Unregistered'] }) });
    const { body } = await emitter.emit(NOTICE, { toPhones: true });
    expect(body).toEqual({ delivered: false, reason: 'no-receiver', desktop: false, window: false, phones: 0, phoneRefusals: ['410 Unregistered'] });
  });

  it('still reports the window when the phone send fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { emitter } = createApp({ sendToPhones: async () => { throw new Error('no store'); } });
    const { body } = await emitter.emit(NOTICE, { toPhones: true });
    expect(body).toEqual({ delivered: true, desktop: false, window: true, phones: 0, phoneRefusals: ['send failed'] });
    warn.mockRestore();
  });

  it('keeps the phone out of a notice posted to the route', async () => {
    const sendToPhones = vi.fn(async () => ({ accepted: 1, refusals: [] }));
    const { app } = createApp({ sendToPhones });
    await request(app).post('/api/notifications/emit').set('Authorization', PLUGIN_TOKEN).send({ ...NOTICE, toPhones: true }).expect(200);
    expect(sendToPhones).not.toHaveBeenCalled();
  });

  it('sends no phone anything while notifications are off', async () => {
    const sendToPhones = vi.fn(async () => ({ accepted: 1, refusals: [] }));
    const { emitter } = createApp({ settings: { nativeNotificationsEnabled: false }, sendToPhones });
    await emitter.emit(NOTICE, { toPhones: true });
    expect(sendToPhones).not.toHaveBeenCalled();
  });
});
