import { useState } from 'react';
import { errorMessage } from '../../api/client';
import { pauseQueue } from '../../api/queue';
import { useQueue } from '../../api/queue-context';
import { useTranslation } from '../../i18n/use-translation';
import { Button } from '../ui/button';

/** User pause: no new work starts, work already in Flow finishes. Resume lives on the banner. */
export default function QueueControls() {
  const { t } = useTranslation();
  const { status, reload } = useQueue();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  if (!status || status.pause.paused) return null;

  async function onPause() {
    setBusy(true);
    setFailure(null);
    try {
      await pauseQueue();
      await reload();
    } catch (err) {
      setFailure(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      {failure && <span className="text-[10px]" style={{ color: 'var(--red)' }}>{failure}</span>}
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void onPause()}>
        {busy ? t('queue.pausing') : t('queue.pause')}
      </Button>
    </div>
  );
}
