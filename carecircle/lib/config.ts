import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

/**
 * API base URL resolution.
 *
 * On Web we default to the current browser hostname on port 4000 right away so
 * F5 reloads work immediately without hitting Android emulator 10.0.2.2.
 * On physical phones we probe Expo/Metro LAN hosts in parallel at startup.
 */
function webDefaultBase(): string | null {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hostname) {
    return `http://${window.location.hostname}:4000/api/v1`;
  }
  return null;
}

const FALLBACK = webDefaultBase() ?? 'http://10.0.2.2:4000/api/v1';
const KNOWN_LAN_HOST = '10.93.109.31';
const ENV = process.env.EXPO_PUBLIC_API_URL;
const STORAGE_KEY = 'cc_api_base';
const MANUAL_KEY = 'cc_api_base_manual';

let runtimeOverride: string | null = webDefaultBase();
let initPromise: Promise<string> | null = null;

function apiBaseFor(host: string): string {
  return `http://${host}:4000/api/v1`;
}

function collectHosts(): string[] {
  const hosts: string[] = [];
  const c = Constants as unknown as Record<string, any>;
  const push = (v: unknown) => {
    if (typeof v !== 'string' || !v) return;
    const stripped = v.replace(/^(?:exp|http|https):\/\//i, '').split('/')[0]?.split('?')[0] ?? '';
    const host = stripped.split(':')[0]?.trim() ?? '';
    if (host && host !== 'localhost' && host !== '127.0.0.1' && /^[a-zA-Z0-9.\-]+$/.test(host) && !hosts.includes(host)) {
      hosts.push(host);
    }
  };

  push(c.expoConfig?.hostUri);
  push(c.expoGoConfig?.debuggerHost);
  push(c.expoGoConfig?.host);
  push(c.linkingUri);
  push(c.manifest2?.extra?.expoClient?.hostUri);
  push(c.manifest2?.extra?.expoGo?.debuggerHost);
  push(c.manifest2?.extra?.expoGo?.host);
  push(c.manifest?.debuggerHost);
  push(c.manifest?.extra?.expoGo?.host);
  push(c.experienceUrl);
  return hosts;
}

const initialExpoHost = Platform.OS !== 'web' ? collectHosts()[0] : undefined;
if (!runtimeOverride && initialExpoHost) {
  runtimeOverride = apiBaseFor(initialExpoHost);
}

function dedupe(items: string[]): string[] {
  return items.filter((v, i) => v && items.indexOf(v) === i);
}

/** Probe a candidate API base with a hard timeout so Android OkHttp cannot hang. */
async function probe(base: string): Promise<boolean> {
  const healthUrl = `${base.replace(/\/api\/v1\/?$/, '')}/health`;
  const controller = new AbortController();
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      try { controller.abort(); } catch { /* ignore */ }
      resolve(false);
    }, 2400);
    fetch(healthUrl, { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then(async (res) => {
        if (!res.ok) return false;
        const data = (await res.json()) as { status?: string };
        return data?.status === 'ok';
      })
      .catch(() => false)
      .then((ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
  });
}

/** Race all candidate hosts in parallel and resolve with the first healthy server. */
function probeFirstFast(candidates: string[]): Promise<string | null> {
  if (candidates.length === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    let pending = candidates.length;
    let settled = false;
    for (const base of candidates) {
      void probe(base).then((ok) => {
        if (ok && !settled) {
          settled = true;
          resolve(base);
          return;
        }
        pending -= 1;
        if (pending === 0 && !settled) {
          settled = true;
          resolve(null);
        }
      });
    }
  });
}

/** Call once at app start (before login) — picks a working API base quickly with hard 1.8s cap. */
export async function initApiBase(): Promise<string> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    let saved: string | null = null;
    let isManual = false;
    try {
      const [rawSaved, manualFlag] = await Promise.all([
        AsyncStorage.getItem(STORAGE_KEY),
        AsyncStorage.getItem(MANUAL_KEY),
      ]);
      saved = rawSaved;
      isManual = manualFlag === '1';
    } catch { /* ignore */ }

    const envBase = ENV ? ENV.replace(/\/+$/, '') : null;
    const webBase = webDefaultBase();
    const expoBases = collectHosts().map(apiBaseFor);
    // Prioritize explicit manual override or bundled production ENV ahead of stale cached LAN URLs.
    const candidates = dedupe([
      ...(webBase ? [webBase] : []),
      ...(isManual && saved ? [saved] : []),
      ...(envBase ? [envBase] : []),
      ...expoBases,
      ...(!isManual && saved ? [saved] : []),
      apiBaseFor(KNOWN_LAN_HOST),
      'http://localhost:4000/api/v1',
      FALLBACK,
    ]);

    if (webBase && (await probe(webBase))) {
      runtimeOverride = webBase;
      return webBase;
    }

    const found = await Promise.race([
      probeFirstFast(candidates),
      new Promise<null>((r) => setTimeout(() => r(null), 2800)),
    ]);
    if (found) {
      runtimeOverride = found;
      if (found !== saved) {
        try { void AsyncStorage.setItem(STORAGE_KEY, found); } catch { /* ignore */ }
      }
      return found;
    }

    runtimeOverride = (isManual && saved) || envBase || webBase || expoBases[0] || saved || FALLBACK;
    return runtimeOverride;
  })();
  return initPromise;
}

/** Ensure API base discovery has finished before sending the first network request. */
export async function ensureApiBaseReady(): Promise<string> {
  if (runtimeOverride && Platform.OS === 'web') return runtimeOverride;
  return initApiBase();
}

export function getApiBase(): string {
  return runtimeOverride ?? ENV?.replace(/\/+$/, '') ?? FALLBACK;
}

/** Root origin (protocol + host + port) for resolving relative media paths. */
export function getApiOrigin(): string {
  return getApiBase().replace(/\/api\/v1\/?$/, '');
}

/** Convert a relative server path (like /api/v1/auth/avatars/...) to an absolute URL. */
export function resolveMediaUrl(url?: string | null): string | null {
  if (!url) return null;
  if (/^(?:https?|file|content|data):/i.test(url)) return url;
  const path = url.startsWith('/') ? url : `/${url}`;
  return `${getApiOrigin()}${path}`;
}

/** Resolve protected media paths (/chat/media/... or /documents/.../file) with ?token=. */
export function resolveAuthorizedMediaUrl(url?: string | null, token?: string | null): string | null {
  const base = resolveMediaUrl(url);
  if (!base) return null;
  const needsToken = base.includes('/chat/media/') || /\/documents\/\d+\/file/.test(base);
  if (!token || !needsToken) return base;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}token=${encodeURIComponent(token)}`;
}

/** Built-in WebSocket endpoint derived from the active API origin. */
export function getWsUrl(token: string): string {
  const origin = getApiOrigin();
  const wsOrigin = origin.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  return `${wsOrigin}/ws?token=${encodeURIComponent(token)}`;
}

/** Read-only paired-device WebSocket endpoint for logged-out / background reminders. */
export function getDeviceWsUrl(deviceToken: string): string {
  const origin = getApiOrigin();
  const wsOrigin = origin.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  return `${wsOrigin}/ws?deviceToken=${encodeURIComponent(deviceToken)}`;
}

export function isDefaultApiBase(): boolean {
  return getApiBase() === FALLBACK;
}

export function setApiBaseOverride(url: string | null): void {
  runtimeOverride = url ? url.replace(/\/+$/, '') : null;
  initPromise = runtimeOverride ? Promise.resolve(runtimeOverride) : null;
}

export async function loadApiBaseOverride(): Promise<void> {
  await initApiBase();
}

export async function saveApiBaseOverride(url: string | null): Promise<void> {
  try {
    if (url) {
      await Promise.all([
        AsyncStorage.setItem(STORAGE_KEY, url),
        AsyncStorage.setItem(MANUAL_KEY, '1'),
      ]);
    } else {
      await Promise.all([
        AsyncStorage.removeItem(STORAGE_KEY),
        AsyncStorage.removeItem(MANUAL_KEY),
      ]);
    }
  } catch { /* ignore */ }
  runtimeOverride = url ? url.replace(/\/+$/, '') : null;
  initPromise = runtimeOverride ? Promise.resolve(runtimeOverride) : null;
}

export const API_BASE = FALLBACK;
