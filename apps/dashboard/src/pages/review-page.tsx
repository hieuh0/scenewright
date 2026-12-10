import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getActiveProject, getReviewFeedback, getVideo, listProjects, listScenes, listVideos } from '../api/resources';
import { useResource } from '../api/use-resource';
import ReviewBoard from '../components/review/review-board';
import { useTranslation } from '../i18n/use-translation';
import { videoOrientation } from '../lib/stage-stats';

const SELECT_STYLE = { background: 'var(--card)', color: 'var(--text)', border: '1px solid var(--border)' };

/**
 * Review board page. The video comes from `?video=`, else the active
 * project's video, like Flow Kit's /fk-review-board.
 */
export default function ReviewPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const videoParam = params.get('video');
  const projectParam = params.get('project');
  const sceneParam = params.get('scene');
  const [resolveError, setResolveError] = useState<string | null>(null);

  // No video in the URL: fall back to the active project's video once.
  useEffect(() => {
    if (videoParam) return;
    let cancelled = false;
    getActiveProject()
      .then((active) => {
        if (cancelled || !active.project_id) return;
        const next = new URLSearchParams();
        next.set('project', active.project_id);
        if (active.video_id) next.set('video', active.video_id);
        setParams(next, { replace: true });
      })
      .catch((err: unknown) => {
        if (!cancelled) setResolveError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [videoParam, setParams]);

  const projectsLoader = useCallback(() => listProjects(), []);
  const projects = useResource(projectsLoader);
  const videosLoader = useCallback(() => (projectParam ? listVideos(projectParam) : Promise.resolve([])), [projectParam]);
  const videos = useResource(videosLoader);

  const boardLoader = useCallback(async () => {
    if (!videoParam) return null;
    const [video, scenes, feedback] = await Promise.all([getVideo(videoParam), listScenes(videoParam), getReviewFeedback(videoParam)]);
    return { video, scenes, feedback };
  }, [videoParam]);
  const board = useResource(boardLoader);

  function choose(project: string | null, video: string | null) {
    const next = new URLSearchParams();
    if (project) next.set('project', project);
    if (video) next.set('video', video);
    setParams(next);
  }

  const projectId = projectParam ?? board.data?.video.project_id ?? '';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-3 items-end flex-wrap">
        <label className="flex flex-col gap-1 text-xs" style={{ color: 'var(--muted)' }}>
          {t('review.projectLabel')}
          <select value={projectId} onChange={(e) => choose(e.target.value || null, null)} className="text-xs px-2 py-1.5 rounded outline-none" style={SELECT_STYLE}>
            <option value="">{t('common.dash')}</option>
            {(projects.data ?? []).filter((p) => p.status !== 'DELETED').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs" style={{ color: 'var(--muted)' }}>
          {t('review.videoLabel')}
          <select value={videoParam ?? ''} onChange={(e) => choose(projectId || null, e.target.value || null)} className="text-xs px-2 py-1.5 rounded outline-none" style={SELECT_STYLE} disabled={!projectId}>
            <option value="">{t('common.dash')}</option>
            {(videos.data ?? []).map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
          </select>
        </label>
        {board.data && <span className="text-[13px] ml-auto" style={{ color: 'var(--muted)' }}>{board.data.video.title}</span>}
      </div>

      {!videoParam ? (
        <div className="text-xs" style={{ color: resolveError ? 'var(--red)' : 'var(--muted)' }}>
          {resolveError ? t('review.loadFailed', { error: resolveError }) : t('review.noVideo')}
        </div>
      ) : board.error ? (
        <div className="text-xs" style={{ color: 'var(--red)' }}>{t('review.loadFailed', { error: board.error })}</div>
      ) : !board.data || board.loading ? (
        <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('review.loading')}</div>
      ) : board.data.scenes.length === 0 ? (
        <div className="text-xs" style={{ color: 'var(--muted)' }}>{t('review.noScenes')}</div>
      ) : (
        <ReviewBoard
          key={board.data.video.id}
          videoId={board.data.video.id}
          videoTitle={board.data.video.title}
          scenes={board.data.scenes}
          orientation={videoOrientation(board.data.video, board.data.scenes)}
          initialFeedback={board.data.feedback}
          initialSceneId={sceneParam}
        />
      )}
    </div>
  );
}
