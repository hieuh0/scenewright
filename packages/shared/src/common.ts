import { z } from 'zod';

export const IdSchema = z.string().min(1).max(128);
export const TimestampSchema = z.string();

/** Material ids are lowercase slugs, e.g. `3d_pixar`. */
export const MaterialIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_]{1,63}$/, 'invalid material id');

export const NameSchema = z.string().trim().min(1).max(200);
export const TextSchema = z.string().max(20_000);
