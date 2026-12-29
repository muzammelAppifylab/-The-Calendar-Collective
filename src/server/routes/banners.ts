import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {BANNER_ID_RE, BANNER_RULES} from '../../lib/banner';
import {SiteKeyMissing} from '../../platform/api';
import {background} from '../../platform/auth/kit';
import type {PrismaClient} from '../../platform/db';
import {completeUpload, createUpload, deleteFile, publicFileUrl} from '../../platform/files';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {PERMISSIONS} from '../permissions';

/**
 * The picture above a service's booking page, or an event's, and a host's photo (docs/API.md has every request and answer): a PUBLIC file of the site's
 * storage (`docs/agent/files.md`). `site:appointment:manage`, or `manage_own`.
 *   POST /site-api/banners                    {name, contentType, size} → 201 {fileId, upload}: the browser PUTs the file
 *   POST /site-api/banners/:fileId/complete   the uploader's own → {banner: {fileId, url}}
 * The service takes it when its form is saved (`bannerFileId`, routes/appointments.ts): only a complete file, uploaded by
 * the person saving, that nothing else has. A host's photo is taken the same way (routes/hosts.ts).
 *
 * No stray files: `banner_files` lists each upload before its bytes go. A banner that is replaced, removed or whose
 * service is deleted goes with it, and an upload never saved goes at the same person's next upload, a day later.
 */

/** Tests swap these (the platform's storage). */
export const bannerDeps = {createUpload, completeUpload, deleteFile};

export const BANNER_GONE = 'That picture is no longer there. Upload it again.';

/** Uploads one person may have waiting (not on a service): more is a script, not somebody choosing a picture. */
const WAITING_MAX = 20;
const DAY_MS = 86_400_000;

/** On no service, event or host's page. */
const UNUSED = {appointment: null, event: null, hostProfile: null} as const;

type BannerWrite = {bannerFileId?: string | null; bannerUrl?: string | null};

/** What a service's row gets for the banner sent; null = it may not have that one. `current`: the one it has. */
export async function bannerFor(db: PrismaClient, fileId: string | null | undefined, me: number, current: string | null): Promise<BannerWrite | null> {
  if (fileId === undefined || fileId === current) return {};
  if (fileId === null) return {bannerFileId: null, bannerUrl: null};
  const file = await db.bannerFile.findFirst({where: {fileId, uploadedBy: me, url: {not: null}, ...UNUSED}, select: {url: true}});
  return file ? {bannerFileId: fileId, bannerUrl: file.url} : null;
}

/** Banners no service has (any more): the file, then its row. One that can't go now stays listed for the next time. */
export async function dropBanners(db: PrismaClient, requestUrl: string, fileIds: string[]): Promise<void> {
  for (const fileId of fileIds) {
    try {
      if (await db.bannerFile.findFirst({where: {fileId, OR: [{appointment: {isNot: null}}, {event: {isNot: null}}, {hostProfile: {isNot: null}}]}, select: {fileId: true}})) continue;
      const gone = await bannerDeps.deleteFile(requestUrl, fileId);
      if (gone.ok || gone.status === 404) await db.bannerFile.deleteMany({where: {fileId, ...UNUSED}});
    } catch (error) {
      console.error(`banner not deleted: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  }
}

const NO_KEY = problem('storage_unavailable', 'File storage isn’t reachable from this computer (no Site Key).');
const statusOf = (status: number) => (status === 402 || status === 409 || status === 413 || status === 422 ? status : 503);

const uploadBody = validator('json', (value: unknown, c) => {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const name = typeof v.name === 'string' ? v.name.trim().slice(0, 200) : '';
  const refuse = (message: string) => c.json({...problem('invalid_input', message), fields: {file: message}}, 422);
  if (!name) return refuse('Choose a picture.');
  if (!(BANNER_RULES.types as readonly unknown[]).includes(v.contentType)) return refuse(BANNER_RULES.typeMessage);
  if (typeof v.size !== 'number' || !Number.isInteger(v.size) || v.size < 1 || v.size > BANNER_RULES.maxBytes) return refuse(BANNER_RULES.sizeMessage);
  return {name, contentType: v.contentType as string, size: v.size};
});

export const bannerRoutes = new Hono()
  .post('/', uploadBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const waiting = await db.bannerFile.findMany({
      where: {uploadedBy: me, ...UNUSED},
      select: {fileId: true, createdAt: true},
      orderBy: {createdAt: 'asc'},
      take: WAITING_MAX,
    });
    const old = waiting.filter(f => f.createdAt.getTime() < Date.now() - DAY_MS).map(f => f.fileId);
    if (old.length) background(c, dropBanners(db, c.req.url, old));
    if (waiting.length - old.length >= WAITING_MAX) {
      return c.json(problem('too_many', 'You uploaded many pictures today without saving them. Save the service first, or try again tomorrow.'), 429);
    }
    try {
      const grant = await bannerDeps.createUpload(c.req.url, {...c.req.valid('json'), visibility: 'public'});
      if (!grant.ok) return c.json(problem(grant.code, grant.message), statusOf(grant.status));
      await db.bannerFile.create({data: {fileId: grant.data.file.id, uploadedBy: me}});
      c.header('Cache-Control', 'private, no-store');
      return c.json({fileId: grant.data.file.id, upload: grant.data.upload}, 201);
    } catch (error) {
      if (error instanceof SiteKeyMissing) return c.json(NO_KEY, 503);
      throw error;
    }
  })

  .post('/:fileId/complete', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const fileId = c.req.param('fileId');
    const found = BANNER_ID_RE.test(fileId)
      ? await db.bannerFile.findFirst({where: {fileId, uploadedBy: c.var.viewer.id!}, select: {url: true}})
      : null;
    if (!found) return c.json(problem('not_found', BANNER_GONE), 404);
    if (found.url) return c.json({banner: {fileId, url: found.url}});
    try {
      const done = await bannerDeps.completeUpload(c.req.url, fileId);
      if (!done.ok) return c.json(problem(done.code, done.message), statusOf(done.status));
      // What the storage says it is, not what the browser said: a picture, public.
      if (done.data.visibility !== 'public' || !(BANNER_RULES.types as readonly string[]).includes(done.data.contentType)) {
        return c.json(problem('invalid_input', BANNER_RULES.typeMessage), 422);
      }
      const url = publicFileUrl(done.data);
      if (url.length > 1000) return c.json(problem('storage_unavailable', 'Storage could not do that. Try again.'), 503);
      await db.bannerFile.update({where: {fileId}, data: {url}});
      return c.json({banner: {fileId, url}});
    } catch (error) {
      if (error instanceof SiteKeyMissing) return c.json(NO_KEY, 503);
      throw error;
    }
  });
