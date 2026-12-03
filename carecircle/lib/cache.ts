import AsyncStorage from '@react-native-async-storage/async-storage';

const PREFIX = 'cc_cache_v1:';
const memoryCache = new Map<string, unknown>();

/** Synchronous in-memory read for 0ms instant screen mounts. */
export function getCached<T>(key: string): T | undefined {
  return memoryCache.get(key) as T | undefined;
}

/** Read from memory first, falling back to persisted AsyncStorage. */
export async function readCache<T>(key: string): Promise<T | undefined> {
  if (memoryCache.has(key)) return memoryCache.get(key) as T;
  try {
    const raw = await AsyncStorage.getItem(PREFIX + key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as T;
    memoryCache.set(key, parsed);
    return parsed;
  } catch {
    return undefined;
  }
}

/** Store in memory synchronously and persist to disk in the background. */
export function setCache<T>(key: string, value: T): void {
  memoryCache.set(key, value);
  try {
    void AsyncStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* ignore storage quota errors */
  }
}

/** Clear all cached API data on sign-out so the next account starts clean. */
export async function clearAppCache(): Promise<void> {
  memoryCache.clear();
  try {
    const keys = await AsyncStorage.getAllKeys();
    const cacheKeys = keys.filter((k) => k.startsWith(PREFIX));
    if (cacheKeys.length > 0) await AsyncStorage.multiRemove(cacheKeys);
  } catch {
    /* ignore */
  }
}
