import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from './client';

export interface Resource<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
}

/**
 * Load data with `loader` (pass a stable, memoised function) and optionally
 * poll it. A newer load supersedes an older one, and nothing is set after unmount.
 * The server has no push channel for the dashboard, so polling replaces Flow
 * Kit's WebSocket event stream.
 */
export function useResource<T>(loader: () => Promise<T>, pollMs?: number): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const mounted = useRef(true);

  const reload = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const next = await loader();
      if (mounted.current && mine === generation.current) {
        setData(next);
        setError(null);
      }
    } catch (err) {
      if (mounted.current && mine === generation.current) setError(errorMessage(err));
    } finally {
      if (mounted.current && mine === generation.current) setLoading(false);
    }
  }, [loader]);

  useEffect(() => {
    mounted.current = true;
    setLoading(true);
    void reload();
    if (!pollMs) {
      return () => {
        mounted.current = false;
      };
    }
    const timer = setInterval(() => void reload(), pollMs);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [reload, pollMs]);

  return { data, error, loading, reload };
}
