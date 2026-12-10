import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity, FlowVoiceListing } from '@scenewright/shared';
import { API_BASE } from '../src/api/client';
import VoicePicker from '../src/components/projects/voice-picker';
import { mockApi } from './fetch-mock';
import { job } from './fixtures';
import { renderApp } from './render';

const LISTING: FlowVoiceListing = {
  source: 'flow',
  read_at: '2026-12-10T07:19:31.310Z',
  voices: [
    { name: 'Kore', gender: 'female', description: 'Female, firm, mid pitch', sample_url: 'https://www.gstatic.com/aitestkitchen/voices/samples/Kore.wav' },
    { name: 'Fenrir', gender: 'male', description: 'Male, excitable, younger pitch', sample_url: 'https://www.gstatic.com/aitestkitchen/voices/samples/Fenrir.wav' },
    { name: 'Pulcherrima', gender: 'ungendered', description: 'Ungendered, forward, mid-high pitch', sample_url: 'https://www.gstatic.com/aitestkitchen/voices/samples/Pulcherrima.wav' },
  ],
};

function entity(over: Partial<Entity> = {}): Entity {
  return {
    id: 'e_1',
    name: 'Lan',
    slug: 'lan',
    entity_type: 'character',
    description: null,
    image_prompt: null,
    voice_description: null,
    reference_image_url: null,
    media_id: null,
    personality: null,
    flow_voice: null,
    voice_style: null,
    created_at: '2026-12-10T00:00:00.000Z',
    updated_at: '2026-12-10T00:00:00.000Z',
    ...over,
  };
}

let played: string[];

beforeEach(() => {
  played = [];
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    played.push(this.src);
    return Promise.resolve();
  });
});

function renderPicker(props: { entity?: Entity; hasFlowCharacter?: boolean } = {}) {
  const onSaved = vi.fn();
  const onError = vi.fn();
  renderApp(<VoicePicker projectId="p_1" entity={props.entity ?? entity()} hasFlowCharacter={props.hasFlowCharacter ?? false} onSaved={onSaved} onError={onError} />);
  return { onSaved, onError };
}

async function openPicker() {
  fireEvent.click(screen.getByRole('button', { name: 'Choose voice' }));
  await screen.findByText('Kore');
}

describe('voice picker', () => {
  it('lists Flow voices, filters them by gender and plays Flow\'s sample', async () => {
    mockApi({ 'GET /flow-voices': () => LISTING });
    renderPicker();
    expect(screen.getByText('Voice: not chosen')).toBeTruthy();
    await openPicker();
    expect(screen.getByText('Male, excitable, younger pitch')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Female' }));
    expect(screen.queryByText('Fenrir')).toBeNull();
    expect(screen.getByText('Kore')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: "Play Flow's sample of Kore" }));
    expect(played).toEqual(['https://www.gstatic.com/aitestkitchen/voices/samples/Kore.wav']);
  });

  it('has Flow speak the line, waits for the job and plays the preview', async () => {
    let checks = 0;
    const { calls } = mockApi({
      'GET /flow-voices': () => LISTING,
      'POST /projects/p_1/flow-voices/preview': () => ({
        status: 202,
        body: { status: 'queued', voice: 'Fenrir', key: 'a'.repeat(24), url: `/flow-voices/previews/${'a'.repeat(24)}`, job: job('j_9', { kind: 'voice', status: 'QUEUED' }) },
      }),
      'GET /jobs/j_9': () => job('j_9', { kind: 'voice', status: ++checks > 1 ? 'SUCCEEDED' : 'RUNNING' }),
    });
    renderPicker();
    await openPicker();
    fireEvent.click(screen.getByRole('button', { name: /^Fenrir/ }));
    fireEvent.change(screen.getByPlaceholderText('A line Lan says, in any language'), { target: { value: 'Xin chào, tôi là Lan.' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. slow and warm'), { target: { value: 'Nói chậm' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hear Fenrir say this line' }));

    expect(await screen.findByText(/Queued: Flow will speak the line in Fenrir/)).toBeTruthy();
    await waitFor(() => expect(played).toEqual([`${API_BASE}/flow-voices/previews/${'a'.repeat(24)}`]), { timeout: 10_000 });
    expect(screen.getByRole('status').textContent).toBe('Playing Fenrir.');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ voice: 'Fenrir', text: 'Xin chào, tôi là Lan.', style: 'Nói chậm' });
  }, 15_000);

  it('plays a cached preview at once and shows why a preview failed', async () => {
    let fail = false;
    mockApi({
      'GET /flow-voices': () => LISTING,
      'POST /projects/p_1/flow-voices/preview': () =>
        fail ? { status: 409, body: { error: 'Link the project to a Flow project first' } } : { status: 'ready', voice: 'Kore', key: 'b'.repeat(24), url: `/flow-voices/previews/${'b'.repeat(24)}` },
    });
    renderPicker({ entity: entity({ flow_voice: 'Kore' }) });
    fireEvent.click(screen.getByRole('button', { name: 'Change voice' }));
    await screen.findByText('Kore');
    fireEvent.change(screen.getByPlaceholderText('A line Lan says, in any language'), { target: { value: 'Hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hear Kore say this line' }));
    await waitFor(() => expect(played).toEqual([`${API_BASE}/flow-voices/previews/${'b'.repeat(24)}`]));

    fail = true;
    fireEvent.click(screen.getByRole('button', { name: 'Hear Kore say this line' }));
    expect(await screen.findByText('Preview failed: Link the project to a Flow project first')).toBeTruthy();
  });

  it('saves the voice and performance on the entity', async () => {
    const { calls } = mockApi({
      'GET /flow-voices': () => LISTING,
      'PATCH /entities/e_1': () => entity({ flow_voice: 'Kore', voice_style: 'Ấm áp' }),
    });
    const { onSaved } = renderPicker({ hasFlowCharacter: true });
    await openPicker();
    fireEvent.click(screen.getByRole('button', { name: /^Kore/ }));
    fireEvent.change(screen.getByPlaceholderText('e.g. slow and warm'), { target: { value: ' Ấm áp ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use Kore' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ flow_voice: 'Kore', voice_style: 'Ấm áp' });
    expect(onSaved.mock.calls[0]![0]).toContain('Its current Flow character keeps its old voice');
    expect(screen.getByRole('button', { name: 'Choose voice' })).toBeTruthy();
  });
});
