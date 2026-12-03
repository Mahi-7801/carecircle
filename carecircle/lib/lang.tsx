import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import { isLang, t, type Lang } from './i18n';

export { LANGUAGES } from './i18n';
export type { Lang } from './i18n';

const LANG_KEY = 'cc_language';

type LangContextValue = {
  lang: Lang;
  setLang: (l: Lang) => void;
  /** Shorthand for t(key, lang) with optional interpolation. */
  t: (key: string, vars?: Record<string, string | number>) => string;
  ready: boolean;
};

const LangContext = createContext<LangContextValue | null>(null);

export function LangProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>('en');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(LANG_KEY)
      .then((v) => {
        if (alive && isLang(v)) setLangState(v);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    AsyncStorage.setItem(LANG_KEY, l).catch(() => {});
  }, []);

  const value = useMemo<LangContextValue>(
    () => ({ lang, setLang, ready, t: (key, vars) => t(key, lang, vars) }),
    [lang, setLang, ready],
  );

  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang(): LangContextValue {
  const ctx = useContext(LangContext);
  if (!ctx) throw new Error('useLang must be used inside LangProvider');
  return ctx;
}
