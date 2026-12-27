import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { one, rows, scalar } from '../../db/pg';
import { bearer, errors, IdParams, uuid } from '../../schemas/common';
import type { AppPlugin } from '../../types/app';
import { AppError, notFound } from '../../utils/errors';

const MAX_BYTES = 3 * 1024 * 1024;
const BODY_LIMIT = 5 * 1024 * 1024; // base64 is a third larger than the picture

const BannerDto = z.object({ id: uuid, url: z.string().describe('Public address of the picture. It changes when the picture changes') });
const BannerBody = z.object({
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  data: z.string().min(1).describe('The picture, base64 encoded (no "data:" prefix). Max 3 MB once decoded. Shown 912 x 344'),
});

const list = async (req: FastifyRequest) =>
  (await rows<{ id: string }>('fn_banners')).map(({ id }) => ({ id, url: `${req.protocol}://${req.host}/api/v1/banners/${id}/image` }));

/** The decoded picture, after checking that it really is one of the announced type */
function pictureOf({ contentType, data }: z.infer<typeof BannerBody>): Buffer {
  const buf = Buffer.from(data, 'base64');
  if (buf.length > MAX_BYTES) throw new AppError(400, 'FILE_TOO_LARGE', 'Pictures can be at most 3 MB');
  const start = buf.toString('latin1', 0, 12);
  const real =
    contentType === 'image/jpeg' ? start.startsWith('\xff\xd8\xff')
    : contentType === 'image/png' ? start.startsWith('\x89PNG\r\n\x1a\n')
    : start.startsWith('RIFF') && start.endsWith('WEBP');
  if (!real) throw new AppError(400, 'VALIDATION_ERROR', 'This file is not a JPG, PNG or WebP picture');
  return buf;
}

/** Public: the banners of the customer home page and their pictures */
export const bannerRoutes: AppPlugin = async (app) => {
  const tags = ['Catalog'];

  app.get('/banners', {
    schema: {
      tags,
      summary: 'Banners of the customer home page, in order',
      description: 'Empty until an admin uploads the first one; the app then shows its built-in picture.',
      response: { 200: z.array(BannerDto) },
    },
  }, list);

  app.get('/banners/:id/image', {
    schema: { tags, summary: 'Picture of a banner', params: IdParams },
  }, async (req, reply) => {
    const banner = await one<{ contentType: string; data: Buffer }>('fn_banner_image', [req.params.id]);
    if (!banner) throw notFound('Banner not found');
    return reply
      .header('content-type', banner.contentType)
      .header('cache-control', 'public, max-age=86400, immutable')
      .header('cross-origin-resource-policy', 'cross-origin') // the web app runs on another address
      .send(banner.data);
  });
};

/** Registered under the admin module, which checks the role. Every change answers with the new list. */
export const adminBannerRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Settings'], security: bearer };

  app.post('/admin/banners', {
    bodyLimit: BODY_LIMIT,
    schema: { ...base, summary: 'Add a home page banner (at most 4)', body: BannerBody, response: { 201: z.array(BannerDto), ...errors(400, 401, 403, 409) } },
  }, async (req, reply) => {
    await scalar('fn_banner_add', [req.auth!.id, req.body.contentType, pictureOf(req.body)]);
    return reply.code(201).send(await list(req));
  });

  app.put('/admin/banners/:id', {
    bodyLimit: BODY_LIMIT,
    schema: {
      ...base,
      summary: 'Change the picture of a banner',
      description: 'The old picture is not kept. The banner gets a new id.',
      params: IdParams,
      body: BannerBody,
      response: { 200: z.array(BannerDto), ...errors(400, 401, 403, 404) },
    },
  }, async (req) => {
    await scalar('fn_banner_replace', [req.auth!.id, req.params.id, req.body.contentType, pictureOf(req.body)]);
    return list(req);
  });

  app.delete('/admin/banners/:id', {
    schema: {
      ...base,
      summary: 'Delete a banner and its picture',
      description: 'Returns 409 for the last banner: change it instead.',
      params: IdParams,
      response: { 200: z.array(BannerDto), ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req) => {
    await scalar('fn_banner_delete', [req.auth!.id, req.params.id]);
    return list(req);
  });
};
