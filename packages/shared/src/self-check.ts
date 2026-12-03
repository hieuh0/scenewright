import { z } from 'zod';
import { RestrictionKindSchema } from './flow-job.js';

/*
 * Selector self-check: the report the extension builds on the Flow page and
 * the body it posts back to the server. The server only stores and shows the
 * report, so unknown extra fields are dropped and sizes capped.
 */

/** `found`: exactly the expected matches; `ambiguous`: more than one where the driver needs one. */
export const ControlStatusSchema = z.enum(['found', 'missing', 'ambiguous', 'not_shown']);
export type ControlStatus = z.infer<typeof ControlStatusSchema>;

/** `required`: the drivers cannot work without it; `optional`: only some job kinds need it. */
export const ControlNeedSchema = z.enum(['required', 'optional']);
export type ControlNeed = z.infer<typeof ControlNeedSchema>;

export const ControlGroupSchema = z.enum(['composer', 'settings', 'agent', 'frames', 'results', 'menus']);
export type ControlGroup = z.infer<typeof ControlGroupSchema>;

export const ControlCheckSchema = z.object({
  key: z.string().min(1).max(100),
  group: ControlGroupSchema,
  need: ControlNeedSchema,
  status: ControlStatusSchema,
  /** Visible matches. */
  count: z.number().int().min(0).max(10_000),
  /** The label pattern from the extension's labels, so a broken entry is easy to locate. */
  pattern: z.string().max(2000),
  note: z.string().max(500).nullable(),
});
export type ControlCheck = z.infer<typeof ControlCheckSchema>;

export const SelfCheckReportSchema = z.object({
  checked_at: z.string().max(40),
  url: z.string().max(2000),
  on_project: z.boolean(),
  /** The project tab the server expected, when it knows the project. */
  expected_project_url: z.string().max(2000).nullable(),
  on_detail_page: z.boolean(),
  settings_open: z.boolean(),
  agent_panel_open: z.boolean(),
  /** Model shown on the settings button, when readable. */
  model_label: z.string().max(500).nullable(),
  /** Result links (`/edit/<uuid>`) visible on the page. */
  result_count: z.number().int().min(0),
  restriction: z.object({ kind: RestrictionKindSchema, text: z.string().max(4000) }).nullable(),
  controls: z.array(ControlCheckSchema).max(100),
  /** True when every required control was found and Flow shows no warning. */
  ok: z.boolean(),
  summary: z.string().max(2000),
});
export type SelfCheckReport = z.infer<typeof SelfCheckReportSchema>;

/** Either a report, or why the extension could not produce one (no tab, unreachable content script). */
export const SelfCheckResultBodySchema = z
  .strictObject({
    report: SelfCheckReportSchema.nullable(),
    error: z.string().max(2000).nullable(),
  })
  .refine((body) => (body.report === null) !== (body.error === null), { message: 'Send a report or an error, not both' });
export type SelfCheckResultBody = z.infer<typeof SelfCheckResultBodySchema>;
