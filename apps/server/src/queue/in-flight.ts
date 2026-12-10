import type { QueueJob } from '@scenewright/shared';

/** Kinds a `click` job may have to render in Flow while other submitted jobs still render. */
const PIPELINE_KINDS = new Set(['image', 'i2v', 'r2v', 't2v']);

/**
 * Can this job be submitted while other jobs render in Flow? Everything else
 * (uploads, characters, Flow projects, edits, upscales, Flow Agent batches)
 * runs alone, from its first click to its download.
 */
export function canPipeline(job: Pick<QueueJob, 'driver' | 'kind'>): boolean {
  return job.driver === 'click' && PIPELINE_KINDS.has(job.kind);
}

/** How long an opened result that belonged to no waiting job is left alone before it is looked at again. */
const RECHECK_MS = 60_000;
/**
 * How long the prompt of a job the queue stopped waiting for (cancelled, or
 * timed out) still blocks new jobs: Flow may still finish it, and its late
 * result must not be taken for another job's.
 */
const GHOST_MS = 15 * 60 * 1000;

/**
 * Could a result showing one of these prompts be taken for the other? The
 * extension finds a prompt on a detail page by containment, so a prompt that
 * contains another one is as ambiguous as the same prompt.
 */
export function promptsOverlap(a: string, b: string): boolean {
  return !a || !b || a.includes(b) || b.includes(a);
}

/** A submitted click job that Flow is rendering, waiting for a collect pass. */
export interface InFlightJob {
  jobId: string;
  projectId: string | null;
  /** The prompt after `normalizePrompt`: how its result is told apart from the others'. */
  prompt: string;
  /** Credit cost counted against `max_credits_per_batch` while it renders. */
  cost: number;
  submittedAt: number;
  deadlineAt: number;
  /** Last progress Flow showed for it, if any. */
  percent: number | null;
  /** Adopted after a restart or disconnect rather than handed off by this run. */
  reconciled: boolean;
}

/** Why the next queued job cannot be submitted while others render, or null when it can. */
export type SubmitBlock = 'exclusive' | 'full' | 'other_project' | 'same_prompt' | 'credits';

/**
 * The submitted click jobs that render in Flow at once, all in one Flow
 * project, plus the results collect passes already opened: taken ones are
 * never opened again, ones that belonged to no job only after a minute.
 */
export class InFlightJobs {
  private readonly jobs = new Map<string, InFlightJob>();
  private readonly opened = new Map<string, number>();
  /** Prompts of jobs no longer waited for whose results may still turn up, until when. */
  private readonly ghosts = new Map<string, number>();

  get size(): number {
    return this.jobs.size;
  }

  has(jobId: string): boolean {
    return this.jobs.has(jobId);
  }

  get(jobId: string): InFlightJob | undefined {
    return this.jobs.get(jobId);
  }

  values(): InFlightJob[] {
    return [...this.jobs.values()];
  }

  add(job: InFlightJob): void {
    this.jobs.set(job.jobId, job);
  }

  /** Forget a job; once none is left, forget the opened results too. */
  delete(jobId: string): void {
    this.jobs.delete(jobId);
    if (this.jobs.size === 0) this.opened.clear();
  }

  /**
   * Stop waiting for a job whose result may still turn up in Flow (cancelled
   * or timed out): its prompt keeps blocking overlapping prompts for a while.
   */
  retire(jobId: string, now: number): void {
    const job = this.jobs.get(jobId);
    if (job) this.ghosts.set(job.prompt, now + GHOST_MS);
    this.delete(jobId);
  }

  /** Does `prompt` overlap the prompt of a waiting job or of a recently retired one? */
  promptTaken(prompt: string, now: number): boolean {
    for (const [ghost, until] of this.ghosts) {
      if (until <= now) this.ghosts.delete(ghost);
      else if (promptsOverlap(prompt, ghost)) return true;
    }
    return this.values().some((job) => promptsOverlap(prompt, job.prompt));
  }

  /** When the retired prompts overlapping `prompt` stop blocking it, or null when none does. */
  ghostUntil(prompt: string, now: number): number | null {
    let until: number | null = null;
    for (const [ghost, end] of this.ghosts) if (end > now && promptsOverlap(prompt, ghost) && (until === null || end > until)) until = end;
    return until;
  }

  /** When the next retired prompt stops blocking, or null when none blocks. */
  nextGhostExpiry(): number | null {
    let next: number | null = null;
    for (const until of this.ghosts.values()) if (next === null || until < next) next = until;
    return next;
  }

  /** Forget the jobs and opened results (a disconnect); retired prompts keep blocking. */
  clear(): void {
    this.jobs.clear();
    this.opened.clear();
  }

  /** The Flow project every waiting job belongs to (undefined when none waits). */
  get projectId(): string | null | undefined {
    return this.jobs.values().next().value?.projectId;
  }

  totalCost(): number {
    let total = 0;
    for (const job of this.jobs.values()) total += job.cost;
    return total;
  }

  /**
   * Can a job with this project, normalized prompt and cost join the jobs that
   * render now? Its result must stay distinguishable by prompt (also from
   * results of retired jobs that may still turn up), and the total cost must
   * stay within `ceiling`.
   */
  block(
    candidate: { pipelinable: boolean; projectId: string | null; prompt: string; cost: number },
    limits: { maxInFlight: number; ceiling: number },
    now: number,
  ): SubmitBlock | null {
    if (this.jobs.size === 0 && !(candidate.pipelinable && this.promptTaken(candidate.prompt, now))) return null;
    if (!candidate.pipelinable) return 'exclusive';
    if (this.jobs.size >= limits.maxInFlight) return 'full';
    if (this.jobs.size && candidate.projectId !== this.projectId) return 'other_project';
    if (this.promptTaken(candidate.prompt, now)) return 'same_prompt';
    if (this.totalCost() + candidate.cost > limits.ceiling) return 'credits';
    return null;
  }

  /** Remember results a collect pass opened: `taken` ones for good, others for a minute. */
  remember(ids: readonly string[], now: number, taken: boolean): void {
    for (const id of ids) this.opened.set(id, taken ? Number.POSITIVE_INFINITY : now + RECHECK_MS);
  }

  /** Results the next collect pass must not open. */
  skipIds(now: number): string[] {
    const ids: string[] = [];
    for (const [id, until] of this.opened) {
      if (until > now) ids.push(id);
      else this.opened.delete(id);
    }
    return ids;
  }
}
