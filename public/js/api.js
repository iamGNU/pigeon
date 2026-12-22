export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const OFFLINE = 'Cannot reach Pigeon. Check that you are on the office network.';

/** Calls the server and returns the parsed answer. Throws ApiError with a message fit to show. */
export async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(OFFLINE, 0);
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.endsWith('/api/bootstrap')) {
    // The server no longer knows this device (its data was reset). Start over,
    // but never reload in a loop.
    const last = Number(sessionStorage.getItem('ls.reloaded') ?? 0);
    if (Date.now() - last > 15_000) {
      sessionStorage.setItem('ls.reloaded', String(Date.now()));
      location.reload();
    }
  }
  if (!res.ok) throw new ApiError(data.error ?? 'Something went wrong. Please try again.', res.status);
  return data;
}

/**
 * Sends one file as the body of a PUT, reporting progress.
 * Returns { promise, abort }.
 */
export function putFile(url, file, onProgress) {
  const xhr = new XMLHttpRequest();
  const promise = new Promise((resolve, reject) => {
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (event) => onProgress(event.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let message = 'The upload failed. Please try again.';
      try {
        message = JSON.parse(xhr.responseText).error ?? message;
      } catch {
        /* keep the general message */
      }
      reject(new ApiError(message, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('The connection was lost while sending.', 0));
    xhr.onabort = () => reject(new ApiError('Cancelled.', -1));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}
