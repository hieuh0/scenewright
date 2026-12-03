import JobTable from '../components/queue/job-table';
import QueueBanner from '../components/queue/queue-banner';
import QueueControls from '../components/queue/queue-controls';
import QueueSummary from '../components/queue/queue-summary';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { useTranslation } from '../i18n/use-translation';

export default function QueuePage() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <QueueBanner />
      <Card className="py-4">
        <CardHeader>
          <CardTitle className="text-xs tracking-widest uppercase">{t('queue.title')}</CardTitle>
          <CardDescription className="text-[11px]">{t('queue.desc')}</CardDescription>
          <CardAction><QueueControls /></CardAction>
        </CardHeader>
        <CardContent><QueueSummary /></CardContent>
      </Card>
      <JobTable />
    </div>
  );
}
