import { z } from 'zod';
import { one, scalar } from '../../db/pg';
import { authenticate } from '../../plugins/auth';
import { strictLimit } from '../../plugins/security';
import { bearer, errors, IdParams, MessageBody, uuid } from '../../schemas/common';
import type { AppPlugin } from '../../types/app';
import { AppError, notFound } from '../../utils/errors';

const MAX_BYTES = 3 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

const UploadBody = z.object({
  fileName: z.string().trim().min(1).max(150),
  contentType: z.enum(TYPES),
  data: z.string().min(1).describe('The file, base64 encoded (no "data:" prefix). Max 3 MB once decoded'),
});
const UploadDto = z.object({
  id: uuid, fileName: z.string(), contentType: z.string(), size: z.number(),
  url: z.string().describe('Public address of the file; use it as an avatar, a vendor logo or a document url'),
});

/** File uploads kept in the database (Render has no disk). Images and PDFs up to 3 MB. */
export const uploadRoutes: AppPlugin = async (app) => {
  const tags = ['Uploads'];

  app.post('/uploads', {
    bodyLimit: 5 * 1024 * 1024,
    preValidation: authenticate,
    config: { rateLimit: strictLimit(30) },
    schema: {
      tags,
      security: bearer,
      summary: 'Upload an image or PDF',
      description: 'Send the file as base64 in JSON. Returns the public `url`; then save it with `PUT /me` (avatar), `PUT /vendor/profile` or `POST /vendor/documents`.',
      body: UploadBody,
      response: { 201: UploadDto, ...errors(400, 401, 413, 429) },
    },
  }, async (req, reply) => {
    const b = req.body;
    const buf = Buffer.from(b.data, 'base64');
    if (buf.length === 0) throw new AppError(400, 'VALIDATION_ERROR', 'The file is empty');
    if (buf.length > MAX_BYTES) throw new AppError(400, 'FILE_TOO_LARGE', 'Files can be at most 3 MB');
    const saved = await one<{ id: string; fileName: string; contentType: string; size: number }>('fn_upload_create', [req.auth!.id, b.fileName, b.contentType, buf]);
    return reply.code(201).send({ ...saved!, url: `${req.protocol}://${req.host}/api/v1/files/${saved!.id}` });
  });

  app.get('/files/:id', {
    schema: { tags, summary: 'Download an uploaded file (public; the id is unguessable)', params: IdParams },
  }, async (req, reply) => {
    const f = await one<{ contentType: string; fileName: string; data: Buffer }>('fn_upload_get', [req.params.id]);
    if (!f) throw notFound('File not found');
    return reply
      .header('content-type', f.contentType)
      .header('content-disposition', `inline; filename="${f.fileName.replace(/[^\w.\- ]/g, '_')}"`)
      .header('cache-control', 'public, max-age=86400, immutable')
      .header('x-content-type-options', 'nosniff')
      .send(f.data);
  });

  app.delete('/uploads/:id', {
    preValidation: authenticate,
    schema: { tags, security: bearer, summary: 'Delete one of my uploads', params: IdParams, response: { 200: MessageBody, ...errors(400, 401, 404) } },
  }, async (req) => {
    await scalar('fn_upload_delete', [req.auth!.id, req.params.id]);
    return { message: 'File deleted' };
  });
};
