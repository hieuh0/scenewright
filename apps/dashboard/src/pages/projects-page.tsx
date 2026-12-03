import { useCallback, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Project } from '@scenewright/shared';
import { getActiveProject, listProjects } from '../api/resources';
import { useResource } from '../api/use-resource';
import { Badge } from '../components/ui/badge';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs';
import type { Translate } from '../i18n/context';
import { projectStatusLabel } from '../i18n/labels';
import { useTranslation } from '../i18n/use-translation';
import ProjectDetailPage from './project-detail-page';

type FilterTab = 'ACTIVE' | 'ARCHIVED' | 'ALL';

function ProjectCard({ project, isActive, onClick, t }: { project: Project; isActive: boolean; onClick: () => void; t: Translate }) {
  const tierTwo = project.user_paygate_tier === 'PAYGATE_TIER_TWO';
  return (
    <Card className="py-4 gap-3 h-full cursor-pointer transition-opacity hover:opacity-90" onClick={onClick} style={isActive ? { borderColor: 'var(--accent)' } : undefined}>
      <CardHeader>
        <CardTitle className="text-sm">{project.name}</CardTitle>
        {project.description && <CardDescription className="text-[11px] leading-relaxed line-clamp-2">{project.description}</CardDescription>}
        <CardAction>
          <Badge variant={tierTwo ? 'default' : 'secondary'}>{tierTwo ? t('projects.tier2') : t('projects.tier1')}</Badge>
        </CardAction>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant="outline">{project.material}</Badge>
          <Badge variant="outline">{projectStatusLabel(t, project.status)}</Badge>
          {isActive && <Badge>{t('projects.activeBadge')}</Badge>}
        </div>
      </CardContent>
      <CardFooter>
        <span className="text-[10px] tracking-wide" style={{ color: 'var(--muted)' }}>
          {t('projects.footer', { date: new Date(project.created_at).toLocaleDateString(), id: project.id.slice(0, 8) })}
        </span>
      </CardFooter>
    </Card>
  );
}

export default function ProjectsPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const [tab, setTab] = useState<FilterTab>('ACTIVE');
  const loader = useCallback(async () => {
    const [projects, active] = await Promise.all([listProjects(), getActiveProject()]);
    return { projects, activeId: active.source === 'explicit' ? active.project_id : null };
  }, []);
  const { data, error, loading } = useResource(loader);

  if (id) return <ProjectDetailPage projectId={id} onBack={() => void navigate('/projects')} />;

  const filtered = (data?.projects ?? []).filter((p) => (tab === 'ALL' ? p.status !== 'DELETED' : p.status === tab));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Tabs value={tab} onValueChange={(v) => setTab(v as FilterTab)}>
          <TabsList>
            <TabsTrigger value="ACTIVE">{t('projects.tab.active')}</TabsTrigger>
            <TabsTrigger value="ARCHIVED">{t('projects.tab.archived')}</TabsTrigger>
            <TabsTrigger value="ALL">{t('projects.tab.all')}</TabsTrigger>
          </TabsList>
        </Tabs>
        <span className="ml-auto text-[11px]" style={{ color: 'var(--muted)' }}>{t('projects.count', { n: filtered.length })}</span>
      </div>
      {error ? (
        <div className="text-xs" style={{ color: 'var(--red)' }}>{t('common.loadFailed', { error })}</div>
      ) : loading ? (
        <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('projects.loading')}</div>
      ) : filtered.length === 0 ? (
        <div className="text-xs" style={{ color: 'var(--muted)' }}>{t(`projects.empty.${tab}`)}</div>
      ) : (
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
          {filtered.map((p) => (
            <ProjectCard key={p.id} project={p} isActive={p.id === data?.activeId} onClick={() => void navigate(`/projects/${p.id}`)} t={t} />
          ))}
        </div>
      )}
    </div>
  );
}
