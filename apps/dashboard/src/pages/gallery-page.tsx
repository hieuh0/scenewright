import { useCallback, useState } from 'react';
import { listProjects, listScenes, listVideos } from '../api/resources';
import { useResource } from '../api/use-resource';
import type { GalleryScene } from '../components/gallery/gallery-types';
import VideoGallery from '../components/gallery/video-gallery';
import { useTranslation } from '../i18n/use-translation';
import { videoOrientation } from '../lib/stage-stats';

export default function GalleryPage() {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState('');
  const projectsLoader = useCallback(async () => (await listProjects()).filter((p) => p.status !== 'DELETED'), []);
  const projects = useResource(projectsLoader);
  const projectId = chosen || projects.data?.[0]?.id || '';

  const mediaLoader = useCallback(async () => {
    if (!projectId) return { videos: 0, scenes: [] as GalleryScene[] };
    const videos = await listVideos(projectId);
    const lists = await Promise.all(videos.map((v) => listScenes(v.id)));
    const scenes = videos.flatMap((video, i) => {
      const list = [...(lists[i] ?? [])].sort((a, b) => a.display_order - b.display_order);
      const orientation = videoOrientation(video, list);
      return list.map((scene) => ({ scene, videoTitle: video.title, orientation }));
    });
    return { videos: videos.length, scenes };
  }, [projectId]);
  const media = useResource(mediaLoader);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-3 flex-wrap items-end">
        <label className="flex flex-col gap-1 text-xs" style={{ color: 'var(--muted)' }}>
          {t('gallery.projectLabel')}
          <select value={projectId} onChange={(e) => setChosen(e.target.value)} className="text-xs px-2 py-1.5 rounded outline-none" style={{ background: 'var(--card)', color: 'var(--text)', border: '1px solid var(--border)' }}>
            {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <span className="text-[11px] ml-auto" style={{ color: 'var(--muted)' }}>
          {t('gallery.count', { videos: media.data?.videos ?? 0, scenes: media.data?.scenes.length ?? 0 })}
        </span>
      </div>
      {projects.error || media.error ? (
        <div className="text-xs" style={{ color: 'var(--red)' }}>{t('common.loadFailed', { error: projects.error ?? media.error ?? '' })}</div>
      ) : media.loading || !media.data ? (
        <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('gallery.loading')}</div>
      ) : (
        <VideoGallery scenes={media.data.scenes} />
      )}
    </div>
  );
}
