import { pipeline } from 'node:stream/promises';

import express from 'express';

import { hasInternalCredential } from '../ui-auth/internal-credential.js';
import { ReviewError } from './video-review.js';

const ROUTE = '/api/vega/reviews';
const PUBLIC_SCOPES = new Set(['tunnel', 'unknown-public']);
const PASSED_HEADERS = ['content-length', 'content-range', 'accept-ranges'];

const deviceOf = ({ label }) => ({ ...(label && { name: label }), app: 'mobile', os: 'ios' });
const isPhone = (client) => client?.authMethod === 'pairing' && client.clientKind === 'mobile' && client.devicePlatform === 'ios';

/**
 * Videos that wait for the owner's word: the lists, the video itself and the decision. Behind the sign-in of `/api`
 * only a paired phone gets further, by its own bearer token. Vega's loopback credential, a browser session, a URL
 * token, another server's token and a tunnel link are refused, so no agent decides through this server.
 */
export function registerVegaVideoReviewRoutes(app, { tunnelAuthController, remoteClientAuthRuntime, getVegaRuntime, logger = console }) {
  /** The paired phone that asks; null for anyone else. */
  const phoneOf = async (req) => {
    if (hasInternalCredential(req) || PUBLIC_SCOPES.has(tunnelAuthController.classifyRequestScope(req))) return null;
    const [, token] = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '') ?? [];
    const client = token ? (await remoteClientAuthRuntime.authenticateBearerToken(token, req))?.client : null;
    return isPhone(client) ? client : null;
  };

  const handle = (work) => async (req, res) => {
    try {
      const phone = await phoneOf(req);
      if (!phone) throw new ReviewError(403, 'phone-only', 'Video onayı yalnız eşleşmiş telefondan verilir.');
      const reviews = await getVegaRuntime()?.videoReviews();
      if (!reviews) throw new ReviewError(503, 'stopped', 'Vega çalışmıyor.');
      res.set('Cache-Control', 'private, no-store');
      await work(reviews, req, res, phone);
    } catch (error) {
      if (res.destroyed) return;
      if (!(error instanceof ReviewError)) logger.warn('[vega] review request failed:', error.message);
      if (res.headersSent) res.destroy();
      else if (error instanceof ReviewError) res.status(error.status).json({ error: error.message, code: error.code });
      else res.status(500).json({ error: 'Video onayı açılamadı.', code: 'failed' });
    }
  };

  app.get(ROUTE, handle(async (reviews, _req, res) => {
    res.json(await reviews.board());
  }));

  app.post(`${ROUTE}/decision`, express.json({ limit: '20kb' }), handle(async (reviews, req, res, phone) => {
    res.json(await reviews.decide(req.body, deviceOf(phone)));
  }));

  app.get(`${ROUTE}/:story/:sha`, handle(async (reviews, req, res) => {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const video = await reviews.video({ ...req.params, range: req.headers.range, signal: gone.signal });
    res.status(video.statusCode).set({ 'Content-Type': 'video/mp4', 'X-Content-Type-Options': 'nosniff' });
    for (const name of PASSED_HEADERS) if (video.headers[name]) res.set(name, video.headers[name]);
    if (req.method === 'HEAD') {
      video.destroy();
      res.end();
      return;
    }
    await pipeline(video, res);
  }));
}
