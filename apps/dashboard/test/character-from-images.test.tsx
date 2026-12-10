import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { characterBodyPrompt, type Entity } from '@scenewright/shared';
import CharacterFromImages from '../src/components/projects/character-from-images';
import { mockApi } from './fetch-mock';
import { renderApp } from './render';

const LAN: Entity = {
  id: 'e_1',
  name: 'Lan',
  slug: 'lan',
  entity_type: 'character',
  description: 'Lan: Young fisherwoman, indigo shirt, conical hat Story context: a storm at sea',
  image_prompt: null,
  voice_description: null,
  reference_image_url: null,
  media_id: null,
  personality: null,
  flow_voice: null,
  voice_style: null,
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
};

function setup() {
  const { calls } = mockApi({
    'POST /projects/p_1/files': () => ({ status: 201, body: { path: '/out/uploads/face-1.png', file_name: 'face-1.png' } }),
    'POST /projects/p_1/flow-characters': () => ({ status: 202, body: { queued: [], skipped: [] } }),
  });
  const onQueued = vi.fn();
  renderApp(<CharacterFromImages projectId="p_1" entity={LAN} onQueued={onQueued} onError={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Create character from images' }));
  const portrait = new File([new Uint8Array([137, 80, 78, 71])], 'face.png', { type: 'image/png' });
  fireEvent.change(document.querySelectorAll<HTMLInputElement>('input[type="file"]')[0]!, { target: { files: [portrait] } });
  return { calls, onQueued };
}

const characterCall = (calls: { method: string; path: string; body: unknown }[]) => calls.find((c) => c.path === '/projects/p_1/flow-characters');

describe('character from images', () => {
  it('lets Flow draw the body from a prompt filled in from the entity, which the user can edit', async () => {
    const { calls, onQueued } = setup();
    await screen.findByText('Portrait (required): face.png');
    fireEvent.click(screen.getByLabelText('No body picture: let Flow draw the body'));
    const box = screen.getByLabelText<HTMLTextAreaElement>('Body prompt (what "Create body" draws)');
    expect(box.value).toBe(characterBodyPrompt(LAN));
    expect(box.value).toContain('Young fisherwoman, indigo shirt, conical hat');
    expect(box.value).not.toContain('storm');

    fireEvent.change(box, { target: { value: 'Full body of Lan barefoot on the sand, plain background' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create character' }));
    await waitFor(() => expect(onQueued).toHaveBeenCalled());
    expect(characterCall(calls)?.body).toEqual({
      entity_ids: ['e_1'],
      portrait_path: '/out/uploads/face-1.png',
      views: ['body'],
      body_prompt: 'Full body of Lan barefoot on the sand, plain background',
    });
    expect(onQueued.mock.calls[0]![0]).toContain('Flow draws its body from your prompt');
  });

  it('asks for no body when the option is left off, and refuses an empty prompt', async () => {
    const { calls, onQueued } = setup();
    await screen.findByText('Portrait (required): face.png');
    fireEvent.click(screen.getByLabelText('No body picture: let Flow draw the body'));
    fireEvent.change(screen.getByLabelText('Body prompt (what "Create body" draws)'), { target: { value: '   ' } });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create character' }).disabled).toBe(true);

    fireEvent.click(screen.getByLabelText('No body picture: let Flow draw the body'));
    fireEvent.click(screen.getByRole('button', { name: 'Create character' }));
    await waitFor(() => expect(onQueued).toHaveBeenCalled());
    expect(characterCall(calls)?.body).toEqual({ entity_ids: ['e_1'], portrait_path: '/out/uploads/face-1.png' });
  });
});
