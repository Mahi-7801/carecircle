import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';

import { setSoundPreferences } from './sounds';

const TTS_KEY = 'cc_tts_enabled';
const HEART_SAFE_KEY = 'cc_heart_safe_v1';
const SOUND_VOL_KEY = 'cc_sound_volume_v1';

function readInitialTtsEnabled(): boolean {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(TTS_KEY) !== '0';
    }
  } catch {
    /* ignore */
  }
  return true;
}

function readInitialHeartSafe(): boolean {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(HEART_SAFE_KEY) === '1';
    }
  } catch {
    /* ignore */
  }
  return false;
}

function readInitialSoundVolume(): number {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(SOUND_VOL_KEY);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return Math.max(0, Math.min(100, Math.round(parsed)));
      }
      if (window.localStorage.getItem(HEART_SAFE_KEY) === '1') return 0;
    }
  } catch {
    /* ignore */
  }
  return 100;
}

type EasyContextValue = {
  ttsEnabled: boolean;
  setTtsEnabled: (v: boolean) => void;
  heartSafeMode: boolean;
  soundVolume: number;
  setSoundPrefs: (opts: { heartSafeMode?: boolean; soundVolume?: number }) => void;
  ready: boolean;
};

const EasyContext = createContext<EasyContextValue | null>(null);

export function EasyModeProvider({ children }: { children: React.ReactNode }) {
  const [ttsEnabled, setTtsEnabledState] = useState<boolean>(readInitialTtsEnabled);
  const [heartSafeMode, setHeartSafeModeState] = useState<boolean>(() => {
    const initialHeart = readInitialHeartSafe();
    const initialVol = readInitialSoundVolume();
    setSoundPreferences({ heartSafeMode: initialHeart, soundVolume: initialVol });
    return initialHeart;
  });
  const [soundVolume, setSoundVolumeState] = useState<number>(readInitialSoundVolume);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([
      AsyncStorage.getItem(TTS_KEY),
      AsyncStorage.getItem(HEART_SAFE_KEY),
      AsyncStorage.getItem(SOUND_VOL_KEY),
    ])
      .then(([tts, rawHeart, rawVol]) => {
        if (!alive) return;
        if (tts !== null) setTtsEnabledState(tts !== '0');
        const nextHeart = rawHeart === '1';
        const parsedVol = rawVol !== null ? Number(rawVol) : nextHeart ? 0 : 100;
        const nextVol = Number.isFinite(parsedVol) ? Math.max(0, Math.min(100, Math.round(parsedVol))) : 100;
        if (rawHeart !== null) setHeartSafeModeState(nextHeart);
        if (rawVol !== null || rawHeart !== null) setSoundVolumeState(nextVol);
        setSoundPreferences({ heartSafeMode: nextHeart, soundVolume: nextVol });
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const setTtsEnabled = useCallback((v: boolean) => {
    setTtsEnabledState(v);
    try {
      if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(TTS_KEY, v ? '1' : '0');
      }
    } catch {
      /* ignore */
    }
    AsyncStorage.setItem(TTS_KEY, v ? '1' : '0').catch(() => {});
  }, []);

  const setSoundPrefs = useCallback((opts: { heartSafeMode?: boolean; soundVolume?: number }) => {
    setHeartSafeModeState((prevHeart) => {
      const nextHeart = opts.heartSafeMode !== undefined ? Boolean(opts.heartSafeMode) : prevHeart;
      if (opts.heartSafeMode !== undefined) {
        try {
          if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem(HEART_SAFE_KEY, nextHeart ? '1' : '0');
          }
        } catch {
          /* ignore */
        }
        AsyncStorage.setItem(HEART_SAFE_KEY, nextHeart ? '1' : '0').catch(() => {});
      }
      setSoundVolumeState((prevVol) => {
        const nextVol =
          opts.soundVolume !== undefined
            ? Math.max(0, Math.min(100, Math.round(opts.soundVolume)))
            : opts.heartSafeMode === true
              ? 0
              : opts.heartSafeMode === false && prevVol === 0
                ? 100
                : prevVol;
        try {
          if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem(SOUND_VOL_KEY, String(nextVol));
          }
        } catch {
          /* ignore */
        }
        AsyncStorage.setItem(SOUND_VOL_KEY, String(nextVol)).catch(() => {});
        setSoundPreferences({ heartSafeMode: nextHeart, soundVolume: nextVol });
        return nextVol;
      });
      return nextHeart;
    });
  }, []);

  const value = useMemo<EasyContextValue>(
    () => ({
      ttsEnabled,
      setTtsEnabled,
      heartSafeMode,
      soundVolume,
      setSoundPrefs,
      ready,
    }),
    [ttsEnabled, setTtsEnabled, heartSafeMode, soundVolume, setSoundPrefs, ready],
  );

  return <EasyContext.Provider value={value}>{children}</EasyContext.Provider>;
}

export function useEasyMode(): EasyContextValue {
  const ctx = useContext(EasyContext);
  if (!ctx) throw new Error('useEasyMode must be used inside EasyModeProvider');
  return ctx;
}
