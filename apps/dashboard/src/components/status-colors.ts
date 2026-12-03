import type { MediaStatus } from '@scenewright/shared';

export const STATUS_COLORS: Record<MediaStatus, string> = {
  COMPLETED: 'var(--green)',
  PROCESSING: 'var(--yellow)',
  PENDING: 'var(--muted)',
  FAILED: 'var(--red)',
};

export const VERDICT_COLORS: Record<string, string> = {
  excellent: 'var(--green)',
  good: 'var(--green)',
  acceptable: 'var(--yellow)',
  poor: 'var(--red)',
  unusable: 'var(--red)',
};

export const SEVERITY_COLORS: Record<string, string> = {
  CRITICAL: 'var(--red)',
  HIGH: 'var(--yellow)',
  MINOR: 'var(--muted)',
};

export function scoreColor(score: number): string {
  return score >= 8 ? 'var(--green)' : score >= 6 ? 'var(--yellow)' : 'var(--red)';
}
