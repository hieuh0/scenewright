import type { QueuePause } from '@scenewright/shared';
import type { RunnableMessage } from '../runtime-messages.js';

/** How the background stands with the local server, as the popup shows it. */
export type Connection = 'connecting' | 'connected' | 'unreachable' | 'unpaired' | 'paired_elsewhere' | 'duplicate' | 'reconnecting';

/** What the work in hand is, in words a person reads. */
export interface WorkSummary {
  title: string;
  detail: string | null;
}

/** Everything the popup shows; the background answers `popup-status` with it. */
export interface PopupStatus {
  version: string;
  port: number;
  extension_id: string;
  connection: Connection;
  pause: QueuePause | null;
  work: WorkSummary | null;
  /** The tab running the work, or null when none is bound yet. */
  work_tab_id: number | null;
  flow_tab_open: boolean;
}

const JOB_TITLES: Record<string, string> = {
  image: 'Generating an image',
  edit_image: 'Editing an image',
  i2v: 'Generating a video',
  t2v: 'Generating a video',
  r2v: 'Generating a video',
  upscale: 'Upscaling a video',
  upload: 'Uploading a file to Flow',
  character: 'Making a character',
  flow_project: 'Creating a Flow project',
};

const DETAIL_MAX = 120;

function clip(text: string): string | null {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  return flat.length > DETAIL_MAX ? `${flat.slice(0, DETAIL_MAX - 1).trimEnd()}…` : flat;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A short title and detail for the unit of work the background holds. */
export function summarizeWork(message: RunnableMessage): WorkSummary {
  switch (message.type) {
    case 'job.assign':
      return { title: JOB_TITLES[message.job.kind] ?? 'Running a job', detail: clip(message.job.prompt) };
    case 'job.reconcile':
      return { title: 'Checking a job’s result', detail: clip(message.job.prompt) };
    case 'batch.assign':
      return { title: 'Running an Agent batch', detail: plural(message.batch.items.length, 'item') };
    case 'batch.reconcile':
      return { title: 'Checking an Agent batch', detail: plural(message.batch.items.length, 'item') };
    case 'batch.download':
      return { title: 'Downloading batch results', detail: plural(message.items.length, 'file') };
    case 'jobs.collect':
      return { title: 'Collecting finished renders', detail: plural(message.collect.items.length, 'job') };
  }
}
