import express from 'express';

import { resolveByteRange } from '../fs/byte-range.js';
import { MediaError } from './media-store.js';

const ROUTE = '/api/vega/media';

const answerError = (res, error) => {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (error instanceof MediaError) res.status(error.status).json({ error: error.message, code: error.code, ...error.extra });
  else res.status(500).json({ error: 'Dosya okunamadı.', code: 'failed' });
};

/**
 * The files of Vega's conversation, by the id its line names; no path goes in or out. `GET` streams with byte ranges.
 * A file from the user comes as `POST { name, size }` and then parts of it (`PUT ?offset=`), so a dropped connection
 * costs one part and neither side holds the file in memory. `/api` already requires a signed-in session or a paired
 * device.
 */
export function registerVegaMediaRoutes(app, { getVegaRuntime, logger = console }) {
  const handle = (work) => async (req, res) => {
    try {
      const media = await getVegaRuntime()?.media();
      if (!media) throw new MediaError(503, 'stopped', 'Vega çalışmıyor.');
      await work(media, req, res);
    } catch (error) {
      if (!(error instanceof MediaError)) logger.warn('[vega] media request failed:', error.message);
      answerError(res, error);
    }
  };

  app.get(`${ROUTE}/:id`, handle(async (media, req, res) => {
    const file = await media.open(req.params.id);
    res.set({
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-cache',
      // Never a page of this origin: a shown HTML or SVG file must not run here.
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Content-Disposition': `${file.kind === 'file' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'Content-Type': file.mime,
      ETag: `"${Buffer.from(file.version).toString('base64url')}"`,
      'X-Content-Type-Options': 'nosniff',
    });
    const range = resolveByteRange(req.headers.range, file.size);
    if (range.kind === 'unsatisfiable') {
      res.status(416).set('Content-Range', `bytes */${file.size}`).end();
      return;
    }
    const start = range.kind === 'range' ? range.start : 0;
    const end = range.kind === 'range' ? range.end : file.size - 1;
    if (range.kind === 'range') res.status(206).set('Content-Range', `bytes ${start}-${end}/${file.size}`);
    res.set('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = await file.stream({ start, end });
    res.on('close', () => stream.destroy());
    stream.on('error', (error) => {
      if (!res.destroyed) logger.warn('[vega] media stream broke:', error.message);
      answerError(res, error);
    });
    stream.pipe(res);
  }));

  app.post(ROUTE, express.json({ limit: '4kb' }), handle(async (media, req, res) => {
    res.json(await media.begin({ name: String(req.body?.name ?? ''), size: req.body?.size }));
  }));

  app.put(`${ROUTE}/:id`, handle(async (media, req, res) => {
    res.json(await media.append(req.params.id, Number(req.query.offset), req));
  }));
}
