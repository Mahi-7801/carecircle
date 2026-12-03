import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';

const TTS_KEY = 'cc_tts_enabled';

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

type EasyContextValue = {
  ttsEnabled: boolean;
  setTtsEnabled: (v: boolean) => void;
  ready: boolean;
};

const EasyContext = createContext<EasyContextValue | null>(null);

export function EasyModeProvider({ children }: { children: React.ReactNode }) {
  const [ttsEnabled, setTtsEnabledState] = useState<boolean>(readInitialTtsEnabled);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(TTS_KEY)
      .then((tts) => {
        if (alive) setTtsEnabledState(tts !== '0');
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

  const value = useMemo<EasyContextValue>(
    () => ({
      ttsEnabled,
      setTtsEnabled,
      ready,
    }),
    [ttsEnabled, setTtsEnabled, ready],
  );

  return <EasyContext.Provider value={value}>{children}</EasyContext.Provider>;
}

export function useEasyMode(): EasyContextValue {
  const ctx = useContext(EasyContext);
  if (!ctx) throw new Error('useEasyMode must be used inside EasyModeProvider');
  return ctx;
}
