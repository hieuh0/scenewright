import type { ServerMessage } from '@scenewright/shared';

type Decision = Extract<ServerMessage, { type: 'job.submit_decision' | 'batch.send_decision' }>;

/**
 * Does this decision end the current unit in the background? A refusal does,
 * because the server released the unit. A duplicate-intent refusal does not:
 * an earlier run of the same unit submitted and is still at work, so the
 * background keeps the unit and its heartbeats (the server keeps its lease).
 * Either way the refused run itself never clicks.
 */
export function refusalEndsWork(decision: Decision): boolean {
  return !decision.allowed && decision.duplicate !== true;
}
