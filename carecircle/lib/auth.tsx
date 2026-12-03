import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { ApiError, api, ensureFreshAccessToken, setTokens, setTokensPersister, setUnauthorizedHandler } from './api';
import { clearAppCache, getCached, readCache, setCache } from './cache';
import { loadApiBaseOverride } from './config';
import type { AuthResponse, User } from './types';

const ACCESS_KEY = 'cc_access_token';
const REFRESH_KEY = 'cc_refresh_token';
const USER_CACHE_KEY = 'auth:user';

async function getTokenItem(key: string): Promise<string | null> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(key);
      }
      return await AsyncStorage.getItem(key);
    }
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

async function setTokenItem(key: string, value: string | null): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        if (value) window.localStorage.setItem(key, value);
        else window.localStorage.removeItem(key);
      }
      if (value) await AsyncStorage.setItem(key, value);
      else await AsyncStorage.removeItem(key);
      return;
    }
    if (value) await SecureStore.setItemAsync(key, value);
    else await SecureStore.deleteItemAsync(key);
  } catch {
    /* ignore storage unavailability */
  }
}

export type AuthStatus = 'loading' | 'authed' | 'guest';

type AuthContextValue = {
  status: AuthStatus;
  user: User | null;
  login: (email: string, password: string) => Promise<User>;
  register: (input: { email: string; password: string; fullName: string; phone?: string }) => Promise<User>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<User>;
  /** Merge locally known user fields after an update. */
  patchUser: (patch: Partial<User>) => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const cachedInitial = getCached<User>(USER_CACHE_KEY) ?? null;
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<User | null>(cachedInitial);
  const mounted = useRef(true);

  const applyTokens = useCallback(async (accessToken: string | null, refreshToken: string | null) => {
    setTokens({ accessToken, refreshToken });
    await Promise.all([
      setTokenItem(ACCESS_KEY, accessToken),
      setTokenItem(REFRESH_KEY, refreshToken),
    ]);
  }, []);

  const clearSession = useCallback(async () => {
    setTokens({ accessToken: null, refreshToken: null });
    await Promise.all([
      setTokenItem(ACCESS_KEY, null),
      setTokenItem(REFRESH_KEY, null),
      clearAppCache().catch(() => { }),
    ]);
    if (mounted.current) {
      setUser(null);
      setStatus('guest');
    }
  }, []);

  const finishAuth = useCallback(
    (res: AuthResponse) => {
      void applyTokens(res.accessToken, res.refreshToken);
      setCache(USER_CACHE_KEY, res.user);
      setUser(res.user);
      setStatus('authed');
      return res.user;
    },
    [applyTokens],
  );

  const refreshUser = useCallback(async (): Promise<User> => {
    const res = await api.get<{ user: User }>('/auth/me');
    setCache(USER_CACHE_KEY, res.user);
    setUser(res.user);
    setStatus('authed');
    return res.user;
  }, []);

  // On launch: probe API, restore tokens, and show cached user immediately while validating in background.
  useEffect(() => {
    mounted.current = true;
    setUnauthorizedHandler(() => {
      void clearSession();
    });
    setTokensPersister((next) => applyTokens(next.accessToken, next.refreshToken));

    // Sync token rotations or sign-outs across browser tabs
    const onWebStorage = (ev: StorageEvent) => {
      if (ev.key !== ACCESS_KEY && ev.key !== REFRESH_KEY) return;
      try {
        const nextAccess = window.localStorage.getItem(ACCESS_KEY);
        const nextRefresh = window.localStorage.getItem(REFRESH_KEY);
        setTokens({ accessToken: nextAccess, refreshToken: nextRefresh });
        if (!nextAccess && !nextRefresh && mounted.current) {
          setUser(null);
          setStatus('guest');
        }
      } catch {
        /* ignore */
      }
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', onWebStorage);
    }

    const safetyTimer = setTimeout(() => {
      if (mounted.current) {
        setStatus((curr) => (curr === 'loading' ? (cachedInitial ? 'authed' : 'guest') : curr));
      }
    }, 3500);

    (async () => {
      try {
        // Discover backend URL in parallel — do NOT block Login/Welcome if user has no tokens yet!
        const baseDiscovery = loadApiBaseOverride().catch(() => { });
        const [access, refresh, cachedUser] = await Promise.all([
          Promise.race([getTokenItem(ACCESS_KEY), new Promise<null>((r) => setTimeout(() => r(null), 1200))]),
          Promise.race([getTokenItem(REFRESH_KEY), new Promise<null>((r) => setTimeout(() => r(null), 1200))]),
          readCache<User>(USER_CACHE_KEY).catch(() => null),
        ]);

        if (!access && !refresh) {
          void baseDiscovery;
          if (mounted.current) setStatus('guest');
          return;
        }

        if (access) {
          setTokens({ accessToken: access, refreshToken: refresh });
          if (cachedUser && mounted.current) {
            setUser(cachedUser);
            setStatus('authed');
            void baseDiscovery.then(() =>
              refreshUser().catch(() => {
                /* unauthorizedHandler handles explicit rejected sessions; network errors keep cached session */
              })
            );
            return;
          }
          await baseDiscovery;
          await refreshUser();
          return;
        }
        if (refresh) {
          setTokens({ accessToken: null, refreshToken: refresh });
          await baseDiscovery;
          const ok = await ensureFreshAccessToken();
          if (!ok) throw new ApiError(401, 'UNAUTHORIZED', 'Session expired');
          await refreshUser();
          return;
        }
        if (mounted.current) setStatus('guest');
      } catch (err) {
        const isAuthFailure =
          err instanceof ApiError ? err.status === 401 || err.status === 403 : false;
        if (isAuthFailure) {
          await clearSession();
        } else if (mounted.current) {
          if (cachedInitial) {
            setStatus('authed');
          } else {
            setStatus('guest');
          }
        }
      } finally {
        clearTimeout(safetyTimer);
      }
    })();

    return () => {
      clearTimeout(safetyTimer);
      mounted.current = false;
      setUnauthorizedHandler(null);
      setTokensPersister(null);
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('storage', onWebStorage);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = useCallback(
    async (email: string, password: string): Promise<User> => {
      const res = await api.post<AuthResponse>('/auth/login', { email, password });
      return finishAuth(res);
    },
    [finishAuth],
  );

  const register = useCallback(
    async (input: { email: string; password: string; fullName: string; phone?: string }): Promise<User> => {
      const body: Record<string, string> = {
        email: input.email,
        password: input.password,
        fullName: input.fullName,
      };
      if (input.phone) body.phone = input.phone;
      const res = await api.post<AuthResponse>('/auth/register', body);
      return finishAuth(res);
    },
    [finishAuth],
  );

  const logout = useCallback(async () => {
    try {
      const refresh = await getTokenItem(REFRESH_KEY);
      if (refresh) await api.post('/auth/logout', { refreshToken: refresh });
    } catch {
      /* best effort */
    }
    await clearSession();
  }, [clearSession]);

  const patchUser = useCallback((patch: Partial<User>) => {
    setUser((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...patch };
      if (!patch.avatarUrl?.startsWith('file:') && !patch.avatarUrl?.startsWith('content:')) {
        setCache(USER_CACHE_KEY, next);
      }
      return next;
    });
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, login, register, logout, refreshUser, patchUser }),
    [status, user, login, register, logout, refreshUser, patchUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export function isAuthError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}
