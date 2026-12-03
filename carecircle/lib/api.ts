import { ensureApiBaseReady, getApiBase } from './config';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /** i18n key for a friendly message. */
  get i18nKey(): string {
    if (this.status >= 500) return 'err.500';
    if (this.status === 400) return 'err.400';
    if (this.status === 401) return 'err.401';
    if (this.status === 403) return 'err.403';
    if (this.status === 404) return 'err.404';
    if (this.status === 409) return 'err.409';
    if (this.status === 429) return 'err.429';
    return 'err.unknown';
  }
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

export function errorMessage(e: unknown): string {
  if (isApiError(e)) return e.message || 'Request failed';
  if (e instanceof Error) return e.message;
  return 'Unexpected error';
}

type TokenSet = { accessToken: string | null; refreshToken: string | null };

const ACCESS_STORAGE_KEY = 'cc_access_token';
const REFRESH_STORAGE_KEY = 'cc_refresh_token';

function readWebToken(key: string): string | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    /* ignore */
  }
  return null;
}

const tokens: TokenSet = {
  accessToken: readWebToken(ACCESS_STORAGE_KEY),
  refreshToken: readWebToken(REFRESH_STORAGE_KEY),
};

export function setTokens(next: TokenSet): void {
  tokens.accessToken = next.accessToken;
  tokens.refreshToken = next.refreshToken;
}

export function getAccessToken(): string | null {
  return tokens.accessToken;
}

export function getRefreshToken(): string | null {
  return tokens.refreshToken;
}

/** Called when a refresh attempt is explicitly rejected (401/403) — AuthProvider registers clearSession. */
let unauthorizedHandler: (() => void) | null = null;
/** Called after tokens are rotated so AuthProvider persists them to storage immediately. */
let tokensPersister: ((next: TokenSet) => Promise<void> | void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

export function setTokensPersister(fn: ((next: TokenSet) => Promise<void> | void) | null): void {
  tokensPersister = fn;
}

async function rawFetch(path: string, init: RequestInit, timeoutMs = 10_000): Promise<Response> {
  await ensureApiBaseReady();
  const url = `${getApiBase()}${path}`;
  const controller = new AbortController();
  const outerSignal = init.signal;
  const onAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    try { controller.abort(); } catch { /* ignore */ }
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', onAbort);
  }
}

function buildHeaders(hasBody: boolean, auth?: boolean): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (hasBody) headers['Content-Type'] = 'application/json';
  if (auth !== false && tokens.accessToken) headers.Authorization = `Bearer ${tokens.accessToken}`;
  return headers;
}

export type RefreshOutcome = 'ok' | 'rejected' | 'transient';

/** Single-flight refresh so parallel 401s (and parallel browser tabs) only refresh once. */
let refreshPromise: Promise<RefreshOutcome> | null = null;

async function withWebRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & {
    locks?: { request: <R>(name: string, cb: () => Promise<R>) => Promise<R> };
  }) : undefined;
  if (nav?.locks?.request) {
    try {
      return await nav.locks.request('cc_auth_refresh', fn);
    } catch {
      /* fall back if Web Locks API unavailable */
    }
  }
  return fn();
}

async function refreshTokens(): Promise<RefreshOutcome> {
  const initialRefresh = tokens.refreshToken ?? readWebToken(REFRESH_STORAGE_KEY);
  if (!initialRefresh) return 'rejected';

  if (!refreshPromise) {
    refreshPromise = withWebRefreshLock(async (): Promise<RefreshOutcome> => {
      try {
        // If another browser tab already rotated tokens into localStorage, adopt them without calling /auth/refresh.
        const latestAccess = readWebToken(ACCESS_STORAGE_KEY);
        const latestRefresh = readWebToken(REFRESH_STORAGE_KEY);
        if (latestAccess && latestRefresh && latestRefresh !== initialRefresh) {
          setTokens({ accessToken: latestAccess, refreshToken: latestRefresh });
          return 'ok';
        }

        const tokenToSend = latestRefresh ?? initialRefresh;
        const res = await rawFetch('/auth/refresh', {
          method: 'POST',
          headers: buildHeaders(true, false),
          body: JSON.stringify({ refreshToken: tokenToSend }),
        });

        if (res.status === 401 || res.status === 403) {
          // One more check in case another tab completed a rotation while our request was in-flight
          const raceAccess = readWebToken(ACCESS_STORAGE_KEY);
          const raceRefresh = readWebToken(REFRESH_STORAGE_KEY);
          if (raceAccess && raceRefresh && raceRefresh !== tokenToSend) {
            setTokens({ accessToken: raceAccess, refreshToken: raceRefresh });
            return 'ok';
          }
          setTokens({ accessToken: null, refreshToken: null });
          return 'rejected';
        }

        if (!res.ok) {
          // Rate limit (429) or server restart (5xx) — keep existing session intact!
          return 'transient';
        }

        const data = (await res.json()) as { accessToken?: string; refreshToken?: string };
        const nextSet: TokenSet = {
          accessToken: data.accessToken ?? null,
          refreshToken: data.refreshToken ?? tokenToSend,
        };
        if (!nextSet.accessToken) return 'transient';

        setTokens(nextSet);
        await tokensPersister?.(nextSet);
        return 'ok';
      } catch {
        // Network error / page reload abort — never invalidate tokens!
        return 'transient';
      } finally {
        setTimeout(() => {
          refreshPromise = null;
        }, 0);
      }
    });
  }
  return refreshPromise;
}

export async function ensureFreshAccessToken(): Promise<boolean> {
  return (await refreshTokens()) === 'ok';
}

async function parseError(res: Response): Promise<ApiError> {
  let code = 'ERROR';
  let message = `Request failed with status ${res.status}`;
  let details: Record<string, unknown> | undefined;
  try {
    const data = (await res.json()) as {
      error?: { code?: string; message?: string; details?: Record<string, unknown> };
    };
    if (data && typeof data === 'object') {
      code = data.error?.code ?? code;
      message = data.error?.message ?? message;
      details = data.error?.details;
    }
  } catch {
    /* non-JSON body */
  }
  return new ApiError(res.status, code, message, details);
}

async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  opts: { auth?: boolean; retried?: boolean } = {},
): Promise<T> {
  const init: RequestInit = {
    method,
    headers: buildHeaders(body !== undefined && body !== null, opts.auth),
    body: body === undefined || body === null ? undefined : JSON.stringify(body),
  };

  let res: Response;
  try {
    res = await rawFetch(path, init);
  } catch (e) {
    throw new ApiError(0, 'NETWORK_ERROR', e instanceof Error ? e.message : 'Network error');
  }

  if (res.status === 401 && opts.auth !== false && !opts.retried) {
    const outcome = await refreshTokens();
    if (outcome === 'ok') {
      return request<T>(method, path, body, { ...opts, retried: true });
    }
    if (outcome === 'rejected') {
      setTokens({ accessToken: null, refreshToken: null });
      unauthorizedHandler?.();
    }
    throw await parseError(res);
  }

  if (!res.ok) throw await parseError(res);

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined as T;
  }
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string) => request<T>('DELETE', path),
};

/** Build a query string from a record, skipping empty values. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}
