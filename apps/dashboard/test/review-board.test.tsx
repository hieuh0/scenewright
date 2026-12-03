import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { ReviewFeedback } from '../src/api/resources';
import { computeLayout, CARD_W, GAP_X, PAD } from '../src/lib/review-layout';
import { markDone, toggleRating } from '../src/lib/review-feedback';
import ReviewPage from '../src/pages/review-page';
import { mockApi } from './fetch-mock';
import { aiReview, project, queueStatus, scene, video } from './fixtures';
import { renderApp } from './render';

const SCENES = [
  scene('s1', 0, { vertical_video_url: '/out/s1.mp4', vertical_image_url: '/out/s1.png' }),
  scene('s2', 1, { chain_type: 'CONTINUATION', parent_scene_id: 's1', video_prompt: 'The fox casts off' }),
  scene('s3', 2),
];

function board(feedback: ReviewFeedback) {
  const puts: ReviewFeedback[] = [];
  const api = mockApi({
    'GET /queue': () => queueStatus(),
    'GET /jobs': () => [],
    'GET /projects': () => [project()],
    'GET /projects/p1/videos': () => [video()],
    'GET /videos/v1': () => video(),
    'GET /videos/v1/scenes': () => SCENES,
    'GET /videos/v1/review-feedback': () => feedback,
    'PUT /videos/v1/review-feedback': (call) => {
      puts.push(call.body as ReviewFeedback);
      return call.body;
    },
  });
  renderApp(
    <Routes>
      <Route path="/review" element={<ReviewPage />} />
    </Routes>,
    { route: '/review?project=p1&video=v1' },
  );
  return { puts, ...api };
}

describe('review board page', () => {
  it('renders every scene, the chain and the stored feedback', async () => {
    board({ s1: { rating: 'redo', text: 'Hands melt', ai_review: aiReview('s1') } });
    expect(await screen.findByTestId('scene-card-1')).toBeTruthy();
    expect(screen.getByTestId('scene-card-2')).toBeTruthy();
    expect(screen.getByTestId('scene-card-3')).toBeTruthy();
    const stats = screen.getByTestId('review-stats').textContent ?? '';
    expect(stats).toContain('0 Good');
    expect(stats).toContain('1 Redo');
    expect(stats).toContain('2 Pending');
    expect(stats).toContain('3 Total');
    expect(within(screen.getByTestId('scene-card-1')).getByTestId('rating-dot')).toBeTruthy();
    expect(screen.getByText('Select a scene to review it.')).toBeTruthy();
  });

  it('shows a scene with its clip, notes and saved AI review when selected', async () => {
    board({ s1: { rating: 'redo', text: 'Hands melt', ai_review: aiReview('s1') } });
    fireEvent.click(await screen.findByTestId('scene-card-1'));
    expect(screen.getByDisplayValue('Hands melt')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Redo/ }).getAttribute('aria-pressed')).toBe('true');
    const ai = screen.getByTestId('ai-review');
    expect(ai.textContent).toContain('poor');
    expect(ai.textContent).toContain('Hands melt into the rope');
    expect(document.querySelector('video')?.getAttribute('src')).toContain('/local-media/scenes/s1/vertical/clip');
  });

  it('saves a rating to the server and updates the counts', async () => {
    const { puts } = board({});
    fireEvent.click(await screen.findByTestId('scene-card-2'));
    // Card snippet plus the detail panel's video prompt.
    expect(screen.getAllByText('The fox casts off')).toHaveLength(2);
    expect(screen.getByText('PARENT SCENE').nextElementSibling?.textContent).toBe('Scene 1');
    fireEvent.click(screen.getByRole('button', { name: /Good/ }));
    expect(screen.getByTestId('review-stats').textContent).toContain('1 Good');
    await waitFor(() => expect(puts).toEqual([{ s2: { rating: 'good' } }]), { timeout: 2000 });
    expect(await screen.findByText('saved')).toBeTruthy();
  });

  it('summarises feedback for the agent', async () => {
    board({ s1: { rating: 'redo', text: 'Hands melt' }, s3: { history: [{ rating: 'skip', text: '', resolved_at: '2026-12-03T00:00:00.000Z' }] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Feedback done' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('3 scenes: 0 good, 1 redo, 0 skip, 2 pending');
    expect(dialog.textContent).toContain('Redo (1)');
    expect(dialog.textContent).toContain('Hands melt');
    expect(dialog.textContent).toContain('Resolved history (1 scenes)');
  });
});

describe('review board logic', () => {
  it('lays chains out as rows and single scenes in a grid below', () => {
    const layout = computeLayout([...SCENES].reverse());
    expect(layout.chains).toEqual([['s1', 's2'], ['s3']]);
    expect(layout.positions.s1).toEqual({ x: PAD, y: PAD });
    expect(layout.positions.s2?.x).toBe(PAD + CARD_W + GAP_X);
    expect(layout.positions.s3?.y).toBeGreaterThan(layout.positions.s1?.y ?? 0);
  });

  it('survives a parent cycle', () => {
    const cyc = [scene('a', 0, { parent_scene_id: 'b' }), scene('b', 1, { parent_scene_id: 'a' })];
    expect(Object.keys(computeLayout(cyc).positions).sort()).toEqual(['a', 'b']);
  });

  it('toggles ratings and archives handled feedback into history', () => {
    let fb = toggleRating({}, 's1', 'redo');
    expect(fb).toEqual({ s1: { rating: 'redo' } });
    expect(toggleRating(fb, 's1', 'redo')).toEqual({});
    fb = { s1: { rating: 'redo', text: 'fix hands' } };
    const done = markDone(fb, 's1', new Date('2026-12-04T00:00:00.000Z'));
    expect(done).toEqual({ s1: { history: [{ rating: 'redo', text: 'fix hands', resolved_at: '2026-12-04T00:00:00.000Z' }] } });
  });
});
