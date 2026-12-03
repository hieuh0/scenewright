import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, NavLink, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { ClipboardCheck, Film, FolderOpen, Globe, LayoutDashboard, ListOrdered, SlidersHorizontal } from 'lucide-react';
import { useQueue } from './api/queue-context';
import { QueueProvider } from './api/queue-provider';
import { getActiveProject, getHealth, getProject } from './api/resources';
import { useResource } from './api/use-resource';
import { TooltipProvider } from './components/ui/tooltip';
import { LanguageProvider } from './i18n/language-provider';
import { LANGS, LANG_LABELS, type Lang, type TranslationKey } from './i18n/translations';
import { useTranslation } from './i18n/use-translation';
import DashboardPage from './pages/dashboard-page';
import GalleryPage from './pages/gallery-page';
import ProjectsPage from './pages/projects-page';
import QueuePage from './pages/queue-page';
import ReviewPage from './pages/review-page';
import SettingsPage from './pages/settings-page';

const NAV: { to: string; icon: typeof LayoutDashboard; labelKey: TranslationKey; exact: boolean }[] = [
  { to: '/', icon: LayoutDashboard, labelKey: 'nav.dashboard', exact: true },
  { to: '/projects', icon: FolderOpen, labelKey: 'nav.projects', exact: false },
  { to: '/review', icon: ClipboardCheck, labelKey: 'nav.review', exact: false },
  { to: '/queue', icon: ListOrdered, labelKey: 'nav.queue', exact: false },
  { to: '/gallery', icon: Film, labelKey: 'nav.gallery', exact: false },
  { to: '/settings', icon: SlidersHorizontal, labelKey: 'nav.settings', exact: false },
];

const SECTION_KEYS: Record<string, TranslationKey> = {
  projects: 'app.breadcrumb.projects',
  review: 'app.breadcrumb.review',
  queue: 'app.breadcrumb.queue',
  gallery: 'app.breadcrumb.gallery',
  settings: 'app.breadcrumb.settings',
};

const TAB_KEYS: Record<string, TranslationKey> = {
  overview: 'app.breadcrumbTab.overview',
  entities: 'app.breadcrumbTab.entities',
  videos: 'app.breadcrumbTab.videos',
  pipeline: 'app.breadcrumbTab.pipeline',
};

const HEALTH_POLL_MS = 10_000;

function useClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function useHealth() {
  const loader = useCallback(async () => {
    const [health, active] = await Promise.all([getHealth(), getActiveProject()]);
    return { health, active };
  }, []);
  return useResource(loader, HEALTH_POLL_MS);
}

function useBreadcrumbs(): string[] {
  const { t } = useTranslation();
  const loc = useLocation();
  const [params] = useSearchParams();
  const projectId = /^\/projects\/([^/]+)/.exec(loc.pathname)?.[1] ?? null;
  const loader = useCallback(async () => (projectId ? (await getProject(decodeURIComponent(projectId))).name : null), [projectId]);
  const { data: projectName } = useResource(loader);

  const section = loc.pathname.split('/')[1] ?? '';
  if (!section) return [t('app.breadcrumb.dashboard')];
  const key = SECTION_KEYS[section];
  const crumbs = key ? [t(key)] : [section];
  if (projectId) {
    crumbs.push(projectName ?? '…');
    const tabKey = TAB_KEYS[params.get('tab') ?? ''];
    if (tabKey) crumbs.push(t(tabKey));
  }
  return crumbs;
}

function LanguageSelect({ compact }: { compact?: boolean }) {
  const { lang, setLang, t } = useTranslation();
  return (
    <select
      value={lang}
      onChange={(e) => setLang(e.target.value as Lang)}
      className={compact ? 'text-[10px] bg-transparent outline-none cursor-pointer' : 'text-[10px] px-2 py-1.5 rounded outline-none w-full cursor-pointer'}
      style={compact ? { color: 'var(--text)' } : { background: 'var(--card)', color: 'var(--text)', border: '1px solid var(--border)' }}
      aria-label={t('app.language')}
    >
      {LANGS.map((l) => <option key={l} value={l} style={{ background: 'var(--surface)' }}>{LANG_LABELS[l]}</option>)}
    </select>
  );
}

function Sidebar({ reachable, activeName }: { reachable: boolean | null; activeName: string | null }) {
  const { t } = useTranslation();
  const { status } = useQueue();

  return (
    <aside className="w-52 flex-shrink-0 flex flex-col border-r" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
      <div className="px-4 py-4 flex items-center gap-2.5 border-b" style={{ borderColor: 'var(--border)' }}>
        <span className="w-[22px] h-[22px] rounded flex items-center justify-center text-xs font-bold" style={{ background: 'var(--accent)', color: 'var(--bg)' }}>S</span>
        <div className="flex flex-col">
          <span className="text-xs font-bold tracking-widest">{t('app.brandName')}</span>
          <span className="text-[9px] tracking-wide" style={{ color: 'var(--muted)' }}>{t('app.brandTag')}</span>
        </div>
      </div>

      <nav className="flex flex-col gap-0.5 px-2.5 py-3">
        {NAV.map(({ to, icon: Icon, labelKey, exact }) => (
          <NavLink
            key={to}
            to={to}
            end={exact}
            className="flex items-center gap-2.5 px-2.5 py-2 rounded text-xs transition-colors hover:opacity-90"
            style={({ isActive }) => ({
              background: isActive ? 'var(--card)' : 'transparent',
              color: isActive ? 'var(--text)' : 'var(--muted)',
              borderLeft: `2px solid ${isActive ? 'var(--accent)' : 'transparent'}`,
            })}
          >
            <Icon size={13} />
            {t(labelKey)}
          </NavLink>
        ))}
      </nav>

      <div className="mt-auto px-4 py-3.5 border-t flex flex-col gap-2.5" style={{ borderColor: 'var(--border)' }}>
        {status?.pause.paused && (
          <NavLink to="/queue" className="text-[10px] font-bold tracking-widest px-2 py-1 rounded text-center" style={{ background: 'rgba(239,68,68,.15)', color: 'var(--red)', border: '1px solid var(--red)' }}>
            {t('app.queuePaused')}
          </NavLink>
        )}
        <div className="flex flex-col gap-0.5 text-[10px]">
          <span className="tracking-widest" style={{ color: 'var(--muted)' }}>{t('app.activeProject')}</span>
          <span className="truncate" title={activeName ?? undefined}>{activeName ?? t('app.noActiveProject')}</span>
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5 text-[10px]" style={{ color: 'var(--muted)' }}>
            <Globe size={11} />
            <span>{t('app.language')}</span>
          </div>
          <LanguageSelect />
        </div>
        <div className="flex items-center gap-1.5 text-[10px]" style={{ color: 'var(--muted)' }}>
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: status?.extension_connected ? 'var(--green)' : 'var(--red)' }} />
          {status ? (status.extension_connected ? t('app.extensionConnected') : t('app.extensionDisconnected')) : t('app.extensionChecking')}
        </div>
        <div className="flex items-center gap-1.5 text-[10px]" style={{ color: 'var(--muted)' }}>
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: reachable ? 'var(--green)' : 'var(--red)' }} />
          {reachable === null ? t('app.serverChecking') : reachable ? t('app.serverOnline') : t('app.serverOffline')}
        </div>
      </div>
    </aside>
  );
}

function Header({ reachable }: { reachable: boolean | null }) {
  const { t } = useTranslation();
  const crumbs = useBreadcrumbs();
  const clock = useClock();
  const live = reachable === true;

  return (
    <header className="flex items-center gap-4 px-5 h-13 flex-shrink-0 border-b" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
      <div className="flex items-center gap-2 text-[11px] tracking-wide" style={{ color: 'var(--muted)' }}>
        <span style={{ color: 'var(--accent)' }}>{t('app.breadcrumbRoot')}</span>
        {crumbs.map((c, i) => (
          <span key={i} className="flex items-center gap-2">
            <span>/</span>
            <span style={{ color: i === crumbs.length - 1 ? 'var(--text)' : 'var(--muted)' }}>{c}</span>
          </span>
        ))}
      </div>
      <span className="ml-auto" />
      <div className="flex items-center gap-3 text-[10px]" style={{ color: 'var(--muted)' }}>
        <div className="flex items-center gap-1.5 px-2 py-1 rounded border" style={{ borderColor: 'var(--border)' }}>
          <Globe size={11} />
          <LanguageSelect compact />
        </div>
        <span className="tracking-wide">{clock.toLocaleTimeString()}</span>
        <span className="flex items-center gap-1.5 px-2.5 py-1 rounded border" style={{ borderColor: 'var(--border)', color: live ? 'var(--green)' : 'var(--red)' }}>
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: live ? 'var(--green)' : 'var(--red)', animation: live ? 'pulse 2s ease-in-out infinite' : 'none' }} />
          {live ? t('app.live') : t('app.offline')}
        </span>
      </div>
    </header>
  );
}

function Layout() {
  const { data, error } = useHealth();
  const reachable = data && !error ? true : error ? false : null;
  return (
    <div className="flex h-screen overflow-hidden" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
      <Sidebar reachable={reachable} activeName={data?.active.project_name ?? null} />
      <div className="flex flex-col flex-1 overflow-hidden">
        <Header reachable={reachable} />
        <main className="flex-1 overflow-auto p-5">
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/projects/:id" element={<ProjectsPage />} />
            <Route path="/review" element={<ReviewPage />} />
            <Route path="/queue" element={<QueuePage />} />
            <Route path="/gallery" element={<GalleryPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<DashboardPage />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}


export default function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
      <LanguageProvider>
        <QueueProvider>
          <TooltipProvider>
            <Layout />
          </TooltipProvider>
        </QueueProvider>
      </LanguageProvider>
    </BrowserRouter>
  );
}
