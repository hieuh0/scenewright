import { describe, expect, it } from 'vitest';
import { ServerMessageSchema } from '@scenewright/shared';
import { refusalEndsWork } from '../src/background/refusal.js';

const JOB = 'job-1';

describe('submit refusals in the background', () => {
  it('ends the unit when the server released it', () => {
    expect(refusalEndsWork({ type: 'job.submit_decision', job_id: JOB, allowed: false, reason: 'queue is paused' })).toBe(true);
    expect(refusalEndsWork({ type: 'batch.send_decision', batch_id: 'b-1', allowed: false, reason: 'queue is paused' })).toBe(true);
  });

  it('keeps the unit (and its heartbeats) on a duplicate intent: the first submit is still at work', () => {
    const parsed = ServerMessageSchema.parse({ type: 'job.submit_decision', job_id: JOB, allowed: false, reason: 'submit intent already recorded', duplicate: true });
    if (parsed.type !== 'job.submit_decision') throw new Error('unexpected message');
    expect(refusalEndsWork(parsed)).toBe(false);
    expect(refusalEndsWork({ type: 'batch.send_decision', batch_id: 'b-1', allowed: false, reason: 'send intent already recorded', duplicate: true })).toBe(false);
  });

  it('does not end the unit on an allowed submit', () => {
    expect(refusalEndsWork({ type: 'job.submit_decision', job_id: JOB, allowed: true, reason: null })).toBe(false);
  });
});
