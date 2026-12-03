import React, { useCallback, useEffect, useRef, useState } from 'react';

/** Async data helper: loading / error / data + reload(). */
export type AsyncState<T> = {
  data: T | null;
  loading: boolean;
  error: unknown;
  reload: (silent?: boolean) => Promise<void>;
};

export function useAsync<T>(fn: () => Promise<T>, deps: React.DependencyList = []): AsyncState<T> {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const mounted = useRef(true);
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const reload = useCallback(async (silent = false) => {
    if (!silent) {
      setError(null);
      setLoading(true);
    }
    try {
      const result = await fnRef.current();
      if (mounted.current) {
        setData(result);
        setError(null);
        setLoading(false);
      }
    } catch (e) {
      if (mounted.current) {
        setError(e);
        setLoading(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    mounted.current = true;
    void reload();
    return () => {
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, loading, error, reload };
}
