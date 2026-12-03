import { MediaToolError } from '../media/ffmpeg.js';
import { CommandNotFoundError, ProcessTimeoutError } from '../media/process.js';
import { HttpError } from './errors.js';

/** Errors a service may raise, and the HTTP status that best describes each. */
export interface ErrorMapping {
  type: abstract new (...args: never[]) => Error;
  status: number;
}

const COMMON: readonly ErrorMapping[] = [
  { type: MediaToolError, status: 500 },
  { type: CommandNotFoundError, status: 503 },
  { type: ProcessTimeoutError, status: 504 },
];

/**
 * Run a service call and turn known failures into HttpErrors that keep their
 * message. The generic handler hides 5xx messages, which would leave an
 * ffmpeg or CLI failure undiagnosable from the API.
 */
export async function withServiceErrors<T>(task: () => Promise<T>, mappings: readonly ErrorMapping[] = []): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof HttpError || !(error instanceof Error)) throw error;
    for (const mapping of [...mappings, ...COMMON]) {
      if (error instanceof mapping.type) {
        const status = 'status' in error && typeof error.status === 'number' && error.status >= 400 ? error.status : mapping.status;
        throw new HttpError(status, error.message);
      }
    }
    throw error;
  }
}
