import { useState } from 'react';
import type { Entity } from '@scenewright/shared';
import { errorMessage } from '../../api/client';
import { createFlowCharacterFromImages, storeImage } from '../../api/resources';
import { useTranslation } from '../../i18n/use-translation';
import { Button } from '../ui/button';
import ImageUploadButton from './image-upload-button';

interface Props {
  projectId: string;
  entity: Entity;
  /** The character was queued: say so and reload. */
  onQueued: (message: string) => void;
  onError: (message: string) => void;
}

/**
 * Make an entity's Flow character from the user's own pictures, as Flow's
 * character page allows: a portrait (required) uploaded as the character's
 * picture and a body picture (optional) uploaded into its Body slot.
 */
export default function CharacterFromImages({ projectId, entity, onQueued, onError }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [portrait, setPortrait] = useState<File | null>(null);
  const [body, setBody] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const wrongType = (file: File) => onError(t('upload.wrongType', { file: file.name }));

  function close() {
    setOpen(false);
    setPortrait(null);
    setBody(null);
  }

  async function create() {
    if (!portrait) return;
    setBusy(true);
    try {
      const portraitPath = (await storeImage(projectId, portrait)).path;
      const bodyPath = body ? (await storeImage(projectId, body)).path : undefined;
      const result = await createFlowCharacterFromImages(projectId, entity.id, portraitPath, bodyPath);
      const skipped = result.skipped[0];
      if (skipped) {
        onError(skipped.reason);
        return;
      }
      onQueued(t(body ? 'character.fromImages.queuedWithBody' : 'character.fromImages.queued', { name: entity.name }));
      close();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button variant="default" size="sm" className="w-full" title={t('character.fromImages.hint')} onClick={() => setOpen(true)}>
        {t('character.fromImages.open')}
      </Button>
    );
  }

  const picked = (file: File | null) => (file ? file.name : t('character.fromImages.none'));
  return (
    <div className="flex flex-col gap-1.5 rounded-md p-2" style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}>
      <span className="text-[10px]" style={{ color: 'var(--muted)' }}>{t('character.fromImages.portrait', { file: picked(portrait) })}</span>
      <ImageUploadButton className="w-full" onFile={(file) => Promise.resolve(setPortrait(file))} onWrongType={wrongType}>
        {t(portrait ? 'character.fromImages.change' : 'character.fromImages.choosePortrait')}
      </ImageUploadButton>
      <span className="text-[10px]" style={{ color: 'var(--muted)' }}>{t('character.fromImages.body', { file: picked(body) })}</span>
      <ImageUploadButton className="w-full" onFile={(file) => Promise.resolve(setBody(file))} onWrongType={wrongType}>
        {t(body ? 'character.fromImages.change' : 'character.fromImages.chooseBody')}
      </ImageUploadButton>
      <div className="flex flex-col gap-1.5 pt-1">
        <Button variant="default" size="sm" className="w-full" disabled={!portrait || busy} onClick={() => void create()}>
          {t('character.fromImages.create')}
        </Button>
        <Button variant="ghost" size="sm" className="w-full" disabled={busy} onClick={close}>
          {t('character.fromImages.cancel')}
        </Button>
      </div>
    </div>
  );
}
