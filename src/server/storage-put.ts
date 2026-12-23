import {config} from '../platform/config';
import type {FileResult, StoredFile, UploadGrant} from '../platform/files';

/**
 * Server code's half of an upload (`docs/agent/files.md`: `putFile` in `files-browser.ts` is the BROWSER's):
 * PUT `body` to the grant `createUpload` gave. A direct grant goes to the storage itself (no JSON: a 2xx is
 * the file); the platform's relay grant is a path the platform says to prefix with SITE_URL from server
 * code, and answers `{data: {file}}`. Never throws: `{ok: false, code}` on anything else.
 */
export async function putFromServer(upload: UploadGrant['upload'], body: Blob, {signal}: {signal?: AbortSignal} = {}): Promise<FileResult<StoredFile>> {
  if (!upload.direct && !config.siteUrl) return {ok: false, status: 0, code: 'E_UPLOAD_FAILED', message: 'No SITE_URL for the relay.'};
  const url = upload.direct ? upload.url : new URL(upload.url, config.siteUrl!).href;
  let res: Response;
  try {
    res = await fetch(url, {method: 'PUT', headers: upload.headers, body, signal});
  } catch {
    return {ok: false, status: 0, code: 'E_UPLOAD_FAILED', message: 'The upload stopped.'};
  }
  if (upload.direct) {
    if (res.ok && upload.file) return {ok: true, data: upload.file};
    return {ok: false, status: res.status, code: res.status === 403 ? 'E_UPLOAD_REFUSED' : `HTTP_${res.status}`, message: 'The upload did not work.'};
  }
  const answer = (await res.json().catch(() => null)) as {data?: {file?: StoredFile}; errors?: Array<{code?: string}>} | null;
  if (res.ok && answer?.data?.file) return {ok: true, data: answer.data.file};
  return {ok: false, status: res.status, code: answer?.errors?.[0]?.code ?? `HTTP_${res.status}`, message: 'The upload did not work.'};
}
