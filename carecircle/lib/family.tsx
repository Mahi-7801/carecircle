import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { api, errorMessage } from './api';
import { useAuth } from './auth';
import { getCached, readCache, setCache } from './cache';
import type { Family, FamilyMember, ListResponse } from './types';

const FAMILY_KEY = 'cc_family_id';
const FAMILY_CACHE_KEY = 'family:snapshot';

function detectDeviceTimeZone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz.trim().length > 1 ? tz.trim() : undefined;
  } catch {
    return undefined;
  }
}

type FamilySnapshot = {
  families: Family[];
  familyId: number | null;
  family: Family | null;
  members: FamilyMember[];
};

type FamilyContextValue = {
  families: Family[];
  familyId: number | null;
  family: Family | null;
  members: FamilyMember[];
  loading: boolean;
  error: string | null;
  /** Reload families + selected family detail; pass silent=true to revalidate without spinner. */
  reload: (silent?: boolean) => Promise<void>;
  selectFamily: (id: number) => Promise<void>;
  createFamily: (name: string) => Promise<Family>;
  patchMember: (userId: number, patch: Partial<Pick<FamilyMember, 'fullName' | 'avatarUrl' | 'phone' | 'email'>>) => void;
};

const FamilyContext = createContext<FamilyContextValue | null>(null);

export function FamilyProvider({ children }: { children: React.ReactNode }) {
  const { status } = useAuth();
  const initial = getCached<FamilySnapshot>(FAMILY_CACHE_KEY);
  const [families, setFamilies] = useState<Family[]>(initial?.families ?? []);
  const [familyId, setFamilyId] = useState<number | null>(initial?.familyId ?? null);
  const [family, setFamily] = useState<Family | null>(initial?.family ?? null);
  const [members, setMembers] = useState<FamilyMember[]>(initial?.members ?? []);
  const [loading, setLoading] = useState(!initial?.familyId);
  const [error, setError] = useState<string | null>(null);
  const hasSnapshotRef = useRef(Boolean(initial?.familyId));

  const persistSnapshot = useCallback((snap: FamilySnapshot) => {
    hasSnapshotRef.current = Boolean(snap.familyId);
    setCache(FAMILY_CACHE_KEY, snap);
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    const res = await api.get<Family & { timezone?: string; members?: FamilyMember[] }>(`/families/${id}`);
    const deviceTz = detectDeviceTimeZone();
    if (deviceTz && deviceTz.toUpperCase() !== 'UTC' && (!res.timezone || res.timezone.toUpperCase() === 'UTC')) {
      void api.patch(`/families/${id}/timezone`, { timezone: deviceTz, onlyIfUtc: true }).catch(() => {});
    }
    const nextFamily: Family = { id: res.id, name: res.name };
    const nextMembers = res.members ?? [];
    setFamily(nextFamily);
    setMembers(nextMembers);
    return { nextFamily, nextMembers };
  }, []);

  const reload = useCallback(
    async (silent = false) => {
      try {
        const [stored, cached] = await Promise.all([
          AsyncStorage.getItem(FAMILY_KEY),
          hasSnapshotRef.current ? Promise.resolve(undefined) : readCache<FamilySnapshot>(FAMILY_CACHE_KEY),
        ]);
        if (cached && !hasSnapshotRef.current && cached.familyId !== null) {
          hasSnapshotRef.current = true;
          setFamilies(cached.families);
          setFamilyId(cached.familyId);
          setFamily(cached.family);
          setMembers(cached.members);
          setLoading(false);
        } else if (!silent && !hasSnapshotRef.current) {
          setLoading(true);
        }
        setError(null);

        const list = await api.get<ListResponse<Family>>('/families');
        const items = list.items ?? [];
        setFamilies(items);
        let id = stored ? Number(stored) : cached?.familyId ?? null;
        if (id === null || Number.isNaN(id) || !items.some((f) => f.id === id)) {
          id = items[0]?.id ?? null;
        }
        setFamilyId(id);
        if (id !== null) {
          const [, detail] = await Promise.all([
            AsyncStorage.setItem(FAMILY_KEY, String(id)),
            loadDetail(id),
          ]);
          persistSnapshot({
            families: items,
            familyId: id,
            family: detail.nextFamily,
            members: detail.nextMembers,
          });
        } else {
          setFamily(null);
          setMembers([]);
          hasSnapshotRef.current = false;
          await AsyncStorage.removeItem(FAMILY_KEY);
          persistSnapshot({ families: items, familyId: null, family: null, members: [] });
        }
      } catch (e) {
        if (!hasSnapshotRef.current) setError(errorMessage(e));
      } finally {
        setLoading(false);
      }
    },
    [loadDetail, persistSnapshot],
  );

  // Bootstrap once signed in; reset when signed out.
  useEffect(() => {
    if (status === 'authed') {
      const timer = setTimeout(() => void reload(false), 0);
      return () => clearTimeout(timer);
    }
    if (status === 'guest') {
      const timer = setTimeout(() => {
        hasSnapshotRef.current = false;
        setFamilies([]);
        setFamilyId(null);
        setFamily(null);
        setMembers([]);
        setLoading(false);
        setError(null);
        void AsyncStorage.removeItem(FAMILY_KEY).catch(() => {});
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [status, reload]);

  const selectFamily = useCallback(
    async (id: number) => {
      setFamilyId(id);
      setError(null);
      try {
        const [, detail] = await Promise.all([
          AsyncStorage.setItem(FAMILY_KEY, String(id)),
          loadDetail(id),
        ]);
        persistSnapshot({
          families,
          familyId: id,
          family: detail.nextFamily,
          members: detail.nextMembers,
        });
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    [families, loadDetail, persistSnapshot],
  );

  const createFamily = useCallback(
    async (name: string): Promise<Family> => {
      const created = await api.post<Family>('/families', { name, timezone: detectDeviceTimeZone() });
      await AsyncStorage.setItem(FAMILY_KEY, String(created.id));
      await reload(false);
      return created;
    },
    [reload],
  );

  const patchMember = useCallback(
    (userId: number, patch: Partial<Pick<FamilyMember, 'fullName' | 'avatarUrl' | 'phone' | 'email'>>) => {
      setMembers((prev) => {
        let changed = false;
        const next = prev.map((m) => {
          if (m.userId !== userId) return m;
          changed = true;
          return { ...m, ...patch };
        });
        return changed ? next : prev;
      });
    },
    [],
  );

  useEffect(() => {
    if (hasSnapshotRef.current && familyId !== null) {
      setCache(FAMILY_CACHE_KEY, { families, familyId, family, members });
    }
  }, [families, familyId, family, members]);

  const effectiveLoading = status === 'loading' || (status === 'authed' && loading && familyId === null);

  const value = useMemo<FamilyContextValue>(
    () => ({ families, familyId, family, members, loading: effectiveLoading, error, reload, selectFamily, createFamily, patchMember }),
    [families, familyId, family, members, effectiveLoading, error, reload, selectFamily, createFamily, patchMember],
  );

  return <FamilyContext.Provider value={value}>{children}</FamilyContext.Provider>;
}

export function useFamily(): FamilyContextValue {
  const ctx = useContext(FamilyContext);
  if (!ctx) throw new Error('useFamily must be used inside FamilyProvider');
  return ctx;
}
