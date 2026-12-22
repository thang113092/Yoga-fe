import { InjectionToken } from '@angular/core';
import { TusUpload } from './video-loaders';

export interface CloudinaryUploadOptions {
  endpoint: string;
  /** Signed form fields from our API, sent with every chunk. */
  fields: Record<string, string>;
  retryDelays: number[];
  onProgress: (bytesSent: number, bytesTotal: number) => void;
  onError: (error: Error) => void;
  onSuccess: () => void;
}

export type CloudinaryUploadFactory = (file: File, options: CloudinaryUploadOptions) => TusUpload;

/** Cloudinary wants every chunk but the last to be over 5 MB. */
export const CLOUDINARY_CHUNK_BYTES = 10_000_000;

/** An answer that trying again will not change (wrong format, too large, out of credits). */
class RefusedError extends Error {}

/** Sends the file to Cloudinary in chunks; a chunk lost to a network or server error is sent again. */
export function cloudinaryUpload(file: File, options: CloudinaryUploadOptions): TusUpload {
  const uploadId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let request: XMLHttpRequest | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let aborted = false;

  const send = (start: number, attempt: number): void => {
    if (aborted) return;
    const end = Math.min(start + CLOUDINARY_CHUNK_BYTES, file.size);
    const form = new FormData();
    for (const [name, value] of Object.entries(options.fields)) form.append(name, value);
    form.append('file', file.slice(start, end), file.name);

    const xhr = new XMLHttpRequest();
    request = xhr;
    xhr.open('POST', options.endpoint);
    if (file.size > CLOUDINARY_CHUNK_BYTES) {
      xhr.setRequestHeader('X-Unique-Upload-Id', uploadId);
      xhr.setRequestHeader('Content-Range', `bytes ${start}-${end - 1}/${file.size}`);
    }
    const failed = (error: Error): void => {
      if (aborted) return;
      const delay = options.retryDelays[attempt];
      if (error instanceof RefusedError || delay === undefined) options.onError(error);
      else timer = setTimeout(() => send(start, attempt + 1), delay);
    };
    // The form adds a little overhead, so the count is capped at the chunk's own size.
    xhr.upload.onprogress = e => options.onProgress(Math.min(start + e.loaded, end), file.size);
    xhr.onerror = () => failed(new Error('lỗi mạng'));
    xhr.onload = () => {
      if (aborted) return;
      if (xhr.status >= 200 && xhr.status < 300) {
        options.onProgress(end, file.size);
        if (end >= file.size) options.onSuccess();
        else send(end, 0);
        return;
      }
      const message = errorMessage(xhr.responseText) ?? `Cloudinary trả lỗi ${xhr.status}`;
      failed(xhr.status >= 400 && xhr.status < 500 ? new RefusedError(message) : new Error(message));
    };
    xhr.send(form);
  };

  return {
    start: () => send(0, 0),
    abort: () => {
      aborted = true;
      if (timer) clearTimeout(timer);
      request?.abort();
    }
  };
}

function errorMessage(body: string): string | null {
  try {
    const message = JSON.parse(body)?.error?.message;
    return typeof message === 'string' && message ? message : null;
  } catch {
    return null;
  }
}

export const CLOUDINARY_UPLOADER = new InjectionToken<CloudinaryUploadFactory>('CLOUDINARY_UPLOADER', {
  providedIn: 'root',
  factory: () => cloudinaryUpload
});
