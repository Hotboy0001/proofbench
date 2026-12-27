export class ApiError extends Error {
  constructor(message, status, path, cause) {
    super(message, { cause });
    this.name = 'ApiError';
    this.status = status;
    this.path = path;
  }
}

export async function requestApi(path, options = {}) {
  const { signal, body, timeoutMs = 15_000, ...rest } = options;
  const headers = { ...options.headers };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    response = await fetch(path, {
      ...rest,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: combined,
    });
  } catch (cause) {
    throw new ApiError('Could not reach the server.', 0, path, cause);
  }
  const raw = await response.text();
  let data = raw;
  if (response.headers.get('content-type')?.toLowerCase().includes('application/json') && raw) {
    try { data = JSON.parse(raw); }
    catch (cause) { throw new ApiError('Invalid server response.', response.status, path, cause); }
  }
  if (!response.ok) {
    const error = typeof data === 'object' && data !== null ? data.error : undefined;
    const message = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : `Request failed (${response.status})`;
    throw new ApiError(message, response.status, path);
  }
  return data || null;
}
