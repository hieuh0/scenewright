import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { ChevronRight, ClipboardCheck, Clapperboard, Film, FolderOpen, LayoutDashboard, ListOrdered, Menu, SlidersHorizontal, X } from 'lucide-react';
import { useQueue } from './api/queue-context';
import { QueueProvider } from './api/queue-provider';
import { getActiveProject, getHealth, getProject } from './api/resources';
import { useResource } from './api/use-resource';
import LanguageSwitch from './components/language-switch';
import { TooltipProvider } from './components/ui/tooltip';
import { LanguageProvider } from './i18n/language-provider';
import type { TranslationKey } from './i18n/translations';
import { useTranslation } from './i18n/use-translation';
import { cn } from './lib/utils';
import DashboardPage from './pages/dashboard-page';
import GalleryPage from './pages/gallery-page';
import ProjectsPage from './pages/projects-page';
import QueuePage from './pages/queue-page';
import ReviewPage from './pages/review-page';
import SettingsPage from './pages/settings-page';

interface NavItem {
  to: string;
  icon: typeof LayoutDashboard;
  labelKey: TranslationKey;
  exact: boolean;
}

const NAV_MAIN: NavItem[] = [
  { to: '/', icon: LayoutDashboard, labelKey: 'nav.dashboard', exact: true },
  { to: '/projects', icon: FolderOpen, labelKey: 'nav.projects', exact: false },
  { to: '/review', icon: ClipboardCheck, labelKey: 'nav.review', exact: false },
  { to: '/queue', icon: ListOrdered, labelKey: 'nav.queue', exact: false },
  { to: '/gallery', icon: Film, labelKey: 'nav.gallery', exact: false },
];
const NAV_SYSTEM: NavItem[] = [{ to: '/settings', icon: SlidersHorizontal, labelKey: 'nav.settings', exact: false }];

const SECTION_TITLES: Record<string, TranslationKey> = {
  '': 'nav.dashboard',
  projects: 'nav.projects',
  review: 'nav.review',
  queue: 'nav.queue',
  gallery: 'nav.gallery',
  settings: 'nav.settings',
};

const SECTION_DESCS: Record<string, TranslationKey> = {
  '': 'page.desc.dashboard',
  projects: 'page.desc.projects',
  review: 'page.desc.review',
  queue: 'page.desc.queue',
  gallery: 'page.desc.gallery',
  settings: 'page.desc.settings',
};

const TAB_KEYS: Record<string, TranslationKey> = {
  overview: 'app.breadcrumbTab.overview',
  entities: 'app.breadcrumbTab.entities',
  videos: 'app.breadcrumbTab.videos',
  pipeline: 'app.breadcrumbTab.pipeline',
};

const HEALTH_POLL_MS = 10_000;

function useHealth() {
  const loader = useCallback(async () => {
    const [health, active] = await Promise.all([getHealth(), getActiveProject()]);
    return { health, active };
  }, []);
  return useResource(loader, HEALTH_POLL_MS);
}

/** Page title, its one-line description, and the trail above it on project pages. */
function usePageHeading(): { title: string; desc: string | null; trail: { label: string; to?: string }[] } {
  const { t } = useTranslation();
  const loc = useLocation();
  const [params] = useSearchParams();
  const projectId = /^\/projects\/([^/]+)/.exec(loc.pathname)?.[1] ?? null;
  const loader = useCallback(async () => (projectId ? (await getProject(decodeURIComponent(projectId))).name : null), [projectId]);
  const { data: projectName } = useResource(loader);

  const section = loc.pathname.split('/')[1] ?? '';
  const titleKey = SECTION_TITLES[section] ?? 'nav.dashboard';
  if (!projectId) {
    const descKey = SECTION_DESCS[section];
    return { title: t(titleKey), desc: descKey ? t(descKey) : null, trail: [] };
  }
  const tabKey = TAB_KEYS[params.get('tab') ?? ''];
  return {
    title: projectName ?? '…',
    desc: tabKey ? t(tabKey) : null,
    trail: [{ label: t('nav.projects'), to: '/projects' }],
  };
}

function StatusDot({ ok, pulse }: { ok: boolean | null; pulse?: boolean }) {
  const color = ok === null ? 'var(--subtle)' : ok ? 'var(--green)' : 'var(--red)';
  return <span aria-hidden className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: color, animation: pulse && ok ? 'pulse 2.4s ease-in-out infinite' : 'none' }} />;
}

function NavItems({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const { t } = useTranslation();
  const { status } = useQueue();
  return (
    <>
      {items.map(({ to, icon: Icon, labelKey, exact }) => (
        <NavLink
          key={to}
          to={to}
          end={exact}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              'group flex items-center gap-3 h-9 px-3 rounded-lg text-sm transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]',
              isActive ? 'font-medium' : 'hover:bg-[var(--card)] hover:text-[var(--text)]',
            )
          }
          style={({ isActive }) => ({
            background: isActive ? 'var(--accent-soft)' : undefined,
            color: isActive ? 'var(--text)' : 'var(--muted)',
          })}
        >
          {({ isActive }) => (
            <>
              <Icon size={17} strokeWidth={1.75} style={{ color: isActive ? 'var(--accent)' : undefined }} />
              <span className="flex-1 truncate">{t(labelKey)}</span>
              {to === '/queue' && status?.pause.paused && (
                <span className="text-[11px] font-medium px-1.5 rounded" style={{ background: 'var(--red-soft)', color: 'var(--red-text)' }}>{t('app.paused')}</span>
              )}
            </>
          )}
        </NavLink>
      ))}
    </>
  );
}

function Sidebar({ reachable, activeId, activeName, open, onClose }: { reachable: boolean | null; activeId: string | null; activeName: string | null; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { status } = useQueue();
  const extension = status ? status.extension_connected : null;

  return (
    <>
      {/* Mobile backdrop: fixed, outside the layout flow. */}
      <div
        aria-hidden
        onClick={onClose}
        className={cn('fixed inset-0 z-30 bg-black/60 lg:hidden transition-opacity duration-200', open ? 'opacity-100' : 'opacity-0 pointer-events-none')}
      />
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex flex-col border-r transition-transform duration-200 lg:static lg:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
        style={{ width: 'var(--sidebar-w)', background: 'var(--surface)', borderColor: 'var(--border)' }}
        aria-label={t('app.navigation')}
      >
        <div className="flex items-center gap-3 px-4 border-b" style={{ height: 'var(--topbar-h)', borderColor: 'var(--border)' }}>
          <span className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}>
            <Clapperboard size={17} strokeWidth={2} />
          </span>
          <div className="flex flex-col leading-tight min-w-0">
            <span className="text-sm font-semibold">{t('app.brandName')}</span>
            <span className="text-xs truncate" style={{ color: 'var(--muted)' }}>{t('app.brandTag')}</span>
          </div>
          <button type="button" onClick={onClose} className="ml-auto lg:hidden w-10 h-10 rounded-lg flex items-center justify-center hover:bg-[var(--card)]" aria-label={t('app.closeMenu')}>
            <X size={18} />
          </button>
        </div>

        <nav className="flex flex-col gap-1 p-3 overflow-y-auto">
          <NavItems items={NAV_MAIN} onNavigate={onClose} />
          <div className="my-2 border-t" style={{ borderColor: 'var(--border)' }} />
          <NavItems items={NAV_SYSTEM} onNavigate={onClose} />
        </nav>

        <div className="mt-auto p-3 flex flex-col gap-3">
          {activeId ? (
            <Link
              to={`/projects/${activeId}`}
              onClick={onClose}
              className="rounded-lg px-3 py-2.5 flex flex-col gap-0.5 transition-colors duration-150 hover:bg-[var(--card-hover)]"
              style={{ background: 'var(--card)', border: '1px solid var(--border)' }}
            >
              <span className="text-xs" style={{ color: 'var(--muted)' }}>{t('app.activeProject')}</span>
              <span className="text-sm font-medium truncate" title={activeName ?? undefined}>{activeName ?? '…'}</span>
            </Link>
          ) : (
            <div className="rounded-lg px-3 py-2.5 flex flex-col gap-0.5" style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>
              <span className="text-xs" style={{ color: 'var(--muted)' }}>{t('app.activeProject')}</span>
              <span className="text-sm" style={{ color: 'var(--muted)' }}>{t('app.noActiveProject')}</span>
            </div>
          )}
          <ul className="flex flex-col gap-1.5 px-1 text-xs" style={{ color: 'var(--muted)' }}>
            <li className="flex items-center gap-2">
              <StatusDot ok={reachable} pulse />
              <span className="flex-1">{t('app.status.server')}</span>
              <span style={{ color: reachable === false ? 'var(--red-text)' : undefined }}>
                {reachable === null ? t('app.status.checking') : reachable ? t('app.status.online') : t('app.status.offline')}
              </span>
            </li>
            <li className="flex items-center gap-2">
              <StatusDot ok={extension} />
              <span className="flex-1">{t('app.status.extension')}</span>
              <span style={{ color: extension === false ? 'var(--red-text)' : undefined }}>
                {extension === null ? t('app.status.checking') : extension ? t('app.status.connected') : t('app.status.disconnected')}
              </span>
            </li>
          </ul>
        </div>
      </aside>
    </>
  );
}

function Topbar({ onMenu }: { onMenu: () => void }) {
  const { t } = useTranslation();
  const { title, desc, trail } = usePageHeading();

  useEffect(() => {
    document.title = `${title} · Scenewright`;
  }, [title]);

  return (
    <header className="flex items-center gap-3 px-4 sm:px-6 flex-shrink-0 border-b" style={{ height: 'var(--topbar-h)', background: 'var(--bg)', borderColor: 'var(--border)' }}>
      <button type="button" onClick={onMenu} className="lg:hidden w-10 h-10 -ml-1 rounded-lg flex items-center justify-center hover:bg-[var(--card)]" aria-label={t('app.openMenu')}>
        <Menu size={19} />
      </button>
      <div className="flex flex-col min-w-0 leading-tight">
        {trail.length > 0 && (
          <nav aria-label={t('app.breadcrumbs')} className="flex items-center gap-1 text-xs" style={{ color: 'var(--muted)' }}>
            {trail.map((c) => (
              <span key={c.label} className="flex items-center gap-1">
                {c.to ? <Link to={c.to} className="hover:text-[var(--text)] hover:underline underline-offset-2">{c.label}</Link> : c.label}
                <ChevronRight size={12} />
              </span>
            ))}
          </nav>
        )}
        <div className="flex items-baseline gap-3 min-w-0">
          <h1 className="text-base font-semibold truncate">{title}</h1>
          {desc && <span className="hidden md:block text-[13px] truncate" style={{ color: 'var(--muted)' }}>{desc}</span>}
        </div>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <LanguageSwitch />
      </div>
    </header>
  );
}

function Layout() {
  const { data, error } = useHealth();
  const reachable = data && !error ? true : error ? false : null;
  const [menuOpen, setMenuOpen] = useState(false);
  const loc = useLocation();
  const { lang } = useTranslation();

  useEffect(() => setMenuOpen(false), [loc.pathname]);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  const activeId = data?.active.project_id ?? null;

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
      <Sidebar reachable={reachable} activeId={activeId} activeName={data?.active.project_name ?? null} open={menuOpen} onClose={() => setMenuOpen(false)} />
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
        <Topbar onMenu={() => setMenuOpen(true)} />
        <main className="flex-1 overflow-auto">
          <div className="mx-auto w-full p-4 sm:p-6" style={{ maxWidth: 'var(--content-max)' }}>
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
          </div>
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
