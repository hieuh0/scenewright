import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Progress } from '../ui/progress';
import { useTranslation } from '../../i18n/use-translation';
import { percent, type StageCount } from '../../lib/stage-stats';

interface StageNodeProps extends StageCount {
  idx: string;
  name: string;
  subtitle: string;
  isActive: boolean;
  onClick: () => void;
}

export default function StageNode({ idx, name, subtitle, done, processing, failed, pending, total, isActive, onClick }: StageNodeProps) {
  const { t } = useTranslation();
  const accent = isActive ? 'var(--accent)' : 'var(--border)';
  const legend: [string, number, string][] = [
    ['var(--green)', done, t('stageNode.done')],
    ['var(--yellow)', processing, t('stageNode.proc')],
    ['var(--red)', failed, t('stageNode.fail')],
    ['var(--border)', pending, t('stageNode.pend')],
  ];

  return (
    <button onClick={onClick} className="flex-1 min-w-0 text-left">
      <Card className="gap-3 py-4">
        <div style={{ height: 2, margin: '-16px 0 0', background: accent }} />
        <CardHeader>
          <CardTitle>
            <span className="text-[10px] tracking-widest" style={{ color: 'var(--muted)' }}>{idx}</span>
            <span className="ml-2 text-sm tracking-wide uppercase">{name}</span>
          </CardTitle>
          <CardDescription>
            <span className="text-xs">{subtitle}</span>
          </CardDescription>
          <CardAction>
            <span className="text-lg tracking-tight" style={{ color: isActive ? 'var(--accent)' : 'var(--text)' }}>{done}</span>
            <span className="text-xs" style={{ color: 'var(--muted)' }}>/{total}</span>
          </CardAction>
        </CardHeader>
        <CardContent>
          <Progress value={percent(done, total)} />
          <div className="flex flex-wrap gap-x-3 gap-y-1.5 mt-3 text-[10px] tracking-wide" style={{ color: 'var(--muted)' }}>
            {legend.map(([color, n, label]) => (
              <span key={label} className="flex items-center gap-1.5">
                <span className="w-1.5 h-1.5" style={{ background: color }} />
                {n} {label}
              </span>
            ))}
          </div>
        </CardContent>
      </Card>
    </button>
  );
}
