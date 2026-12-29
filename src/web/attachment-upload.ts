// File: src/web/attachment-upload.ts
//
// Sends one file to the server. XMLHttpRequest rather than fetch, because only
// it reports how much of the request body has been sent.
import type { UploadedAttachment } from '../shared/attachments.js';
import { ApiError, getLocalProxyToken } from './api.js';

export interface UploadOptions {
  signal: AbortSignal;
  /** Share of the file sent so far, 0 to 1. */
  onProgress: (sent: number) => void;
}

function errorFrom(xhr: XMLHttpRequest): ApiError {
  try {
    const body = JSON.parse(xhr.responseText) as { message?: string; error?: string; code?: string };
    if (body.message || body.error) return new ApiError(xhr.status, (body.message || body.error)!, body.code);
  } catch {
    // Not from Muster: a reverse proxy answered with its own page.
  }
  return new ApiError(xhr.status, xhr.status === 413
    ? 'The file is larger than this server accepts.'
    : `The upload failed (status ${xhr.status}).`);
}

export function uploadAttachment(projectId: string, file: File, { signal, onProgress }: UploadOptions): Promise<UploadedAttachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const name = (file.name || 'image').slice(-255);
    xhr.open('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/attachments?filename=${encodeURIComponent(name)}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    const localToken = getLocalProxyToken();
    if (localToken) xhr.setRequestHeader('Authorization', `Bearer ${localToken}`);
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); };
    xhr.onload = () => {
      if (xhr.status === 201) resolve(JSON.parse(xhr.responseText) as UploadedAttachment);
      else reject(errorFrom(xhr));
    };
    xhr.onerror = () => reject(new Error('The upload failed. Check your connection and try again.'));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}
