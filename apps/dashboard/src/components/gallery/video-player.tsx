import { useEffect, useState } from 'react';
import type { ChainType } from '@scenewright/shared';
import { useTranslation } from '../../i18n/use-translation';
import { chainLabel } from '../../i18n/labels';
import { sceneClipUrl } from '../../lib/media';
import type { GalleryScene } from './gallery-types';

interface VideoPlayerProps {
  scenes: GalleryScene[];
  initialIndex: number;
  onClose: () => void;
}

function chainBadgeStyle(chain: ChainType) {
  if (chain === 'ROOT') return { background: 'var(--accent)', color: '#fff' };
  if (chain === 'CONTINUATION') return { background: 'var(--green)', color: '#fff' };
  return { background: 'var(--yellow)', color: '#000' };
}

export default function VideoPlayer({ scenes, initialIndex, onClose }: VideoPlayerProps) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(initialIndex);
  const current = scenes[index];

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1));
      if (e.key === 'ArrowRight') setIndex((i) => Math.min(scenes.length - 1, i + 1));
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scenes.length, onClose]);

  if (!current) return null;
  const { scene, videoTitle, orientation } = current;
  const src = sceneClipUrl(scene, orientation) ?? '';
  const names = scene.character_names ?? [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.85)' }} onClick={onClose}>
      <div className="flex rounded-lg overflow-hidden relative" style={{ maxHeight: '90vh', maxWidth: '90vw', background: 'var(--surface)' }} onClick={(e) => e.stopPropagation()}>
        <button className="absolute top-2 right-2 z-10 w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold" style={{ background: 'rgba(0,0,0,0.6)', color: 'var(--text)' }} onClick={onClose} aria-label={t('common.close')}>
          X
        </button>
        <div className="flex items-center justify-center" style={{ background: '#000', minWidth: 280, maxWidth: '60vw' }}>
          <video key={src} src={src} controls autoPlay className="h-full" style={{ maxHeight: '90vh', maxWidth: '60vw', display: 'block' }} />
        </div>
        <div className="flex flex-col p-4 gap-3 overflow-y-auto" style={{ width: 320, background: 'var(--surface)', borderLeft: '1px solid var(--border)' }}>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-bold px-2 py-0.5 rounded" style={{ background: 'var(--card)', color: 'var(--muted)' }}>
              {videoTitle} · {t('videoPlayer.sceneLabel', { n: scene.display_order + 1 })}
            </span>
            <span className="text-xs font-semibold px-2 py-0.5 rounded" style={chainBadgeStyle(scene.chain_type)}>{chainLabel(t, scene.chain_type)}</span>
          </div>
          {scene.prompt && (
            <div>
              <div className="text-xs font-bold mb-1" style={{ color: 'var(--muted)' }}>{t('videoPlayer.prompt')}</div>
              <div className="text-xs" style={{ color: 'var(--text)' }}>{scene.prompt}</div>
            </div>
          )}
          {scene.video_prompt && (
            <div>
              <div className="text-xs font-bold mb-1" style={{ color: 'var(--muted)' }}>{t('videoPlayer.videoPrompt')}</div>
              <div className="text-xs whitespace-pre-wrap" style={{ color: 'var(--text)' }}>{scene.video_prompt}</div>
            </div>
          )}
          {names.length > 0 && (
            <div>
              <div className="text-xs font-bold mb-1" style={{ color: 'var(--muted)' }}>{t('videoPlayer.characters')}</div>
              <div className="flex flex-wrap gap-1">
                {names.map((name) => (
                  <span key={name} className="text-xs px-2 py-0.5 rounded" style={{ background: 'var(--card)', color: 'var(--accent)' }}>{name}</span>
                ))}
              </div>
            </div>
          )}
          <a href={src} download={`scene-${scene.display_order + 1}.mp4`} className="text-xs px-3 py-1.5 rounded text-center font-semibold mt-auto" style={{ background: 'var(--accent)', color: '#fff', textDecoration: 'none' }}>
            {t('videoPlayer.download')}
          </a>
          <div className="flex gap-2">
            <button disabled={index === 0} onClick={() => setIndex((i) => i - 1)} className="flex-1 text-xs py-1.5 rounded font-semibold disabled:opacity-30" style={{ background: 'var(--card)', color: 'var(--text)', border: '1px solid var(--border)' }}>
              {t('videoPlayer.prev')}
            </button>
            <button disabled={index === scenes.length - 1} onClick={() => setIndex((i) => i + 1)} className="flex-1 text-xs py-1.5 rounded font-semibold disabled:opacity-30" style={{ background: 'var(--card)', color: 'var(--text)', border: '1px solid var(--border)' }}>
              {t('videoPlayer.next')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
