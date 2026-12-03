import { useState } from 'react';
import { Badge } from '../ui/badge';
import { useTranslation } from '../../i18n/use-translation';
import { sceneClipUrl, sceneMediaUrl, sceneSlotRef } from '../../lib/media';
import type { GalleryScene } from './gallery-types';
import VideoPlayer from './video-player';

export default function VideoGallery({ scenes }: { scenes: GalleryScene[] }) {
  const { t } = useTranslation();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const playable = scenes.filter((g) => sceneClipUrl(g.scene, g.orientation) !== null);

  if (playable.length === 0) {
    return <div className="flex items-center justify-center py-16" style={{ color: 'var(--muted)' }}>{t('gallery.empty')}</div>;
  }

  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
        {playable.map((g, idx) => {
          const thumb = sceneMediaUrl(g.scene, g.orientation, 'image');
          const upscaled = sceneSlotRef(g.scene, g.orientation, 'upscale') !== null;
          return (
            <div
              key={g.scene.id}
              className="relative rounded-lg overflow-hidden cursor-pointer transition-transform hover:scale-105"
              style={{ border: '1px solid var(--border)', background: 'var(--card)' }}
              onClick={() => setActiveIndex(idx)}
            >
              <div className="relative" style={{ aspectRatio: g.orientation === 'VERTICAL' ? '9/16' : '16/9' }}>
                {thumb ? (
                  <img src={thumb} alt={t('gallery.sceneAlt', { n: g.scene.display_order + 1 })} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center" style={{ background: 'var(--surface)', color: 'var(--muted)' }}>{t('gallery.noImage')}</div>
                )}
                <div className="absolute inset-0 flex flex-col justify-between p-2" style={{ background: 'linear-gradient(to bottom, rgba(0,0,0,0.4) 0%, transparent 30%, transparent 70%, rgba(0,0,0,0.6) 100%)' }}>
                  <div className="flex items-start justify-between gap-1">
                    <span className="text-xs font-bold px-1.5 py-0.5 rounded" style={{ background: 'rgba(0,0,0,0.6)', color: 'var(--text)' }}>#{g.scene.display_order + 1}</span>
                    <Badge variant={upscaled ? 'default' : 'secondary'}>{upscaled ? t('gallery.badgeUpscaled') : t('gallery.badgeVideo')}</Badge>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[10px] truncate" style={{ color: 'var(--muted)' }}>{g.videoTitle}</span>
                    <div className="text-xs truncate" style={{ color: 'var(--text)' }}>{g.scene.prompt?.slice(0, 60) ?? ''}</div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {activeIndex !== null && <VideoPlayer scenes={playable} initialIndex={activeIndex} onClose={() => setActiveIndex(null)} />}
    </>
  );
}
