import { useCallback, useMemo, type ReactNode } from 'react';
import { getQueueStatus, listJobs } from './queue';
import { QueueContext } from './queue-context';
import { useResource } from './use-resource';

const POLL_MS = 5_000;

/** One poller for queue status and jobs, shared by the sidebar, banner, dashboard and queue page. */
export function QueueProvider({ children, pollMs = POLL_MS }: { children: ReactNode; pollMs?: number }) {
  const loader = useCallback(async () => {
    const [status, jobs] = await Promise.all([getQueueStatus(), listJobs()]);
    return { status, jobs };
  }, []);
  const { data, error, reload } = useResource(loader, pollMs);
  const value = useMemo(() => ({ status: data?.status ?? null, jobs: data?.jobs ?? null, error, reload }), [data, error, reload]);
  return <QueueContext.Provider value={value}>{children}</QueueContext.Provider>;
}
