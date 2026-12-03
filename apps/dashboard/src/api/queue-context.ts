import { createContext, useContext } from 'react';
import type { QueueJob, QueueStatus } from '@scenewright/shared';

export interface QueueContextValue {
  /** null until the first successful load. */
  status: QueueStatus | null;
  jobs: QueueJob[] | null;
  error: string | null;
  reload: () => Promise<void>;
}

export const QueueContext = createContext<QueueContextValue | null>(null);

export function useQueue(): QueueContextValue {
  const ctx = useContext(QueueContext);
  if (!ctx) throw new Error('useQueue must be used within a QueueProvider');
  return ctx;
}
