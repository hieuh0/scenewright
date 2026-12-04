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
  /**
   * What is visible, for fixing labels: each text box's attributes and the
   * accessible name of each visible control. Read-only; absent from older extensions.
   */
  inventory: z
    .object({
      textboxes: z.array(z.object({ tag: z.string().max(40), role: z.string().max(40).nullable(), aria_label: z.string().max(300).nullable(), placeholder: z.string().max(300).nullable(), data_placeholder: z.string().max(300).nullable(), text: z.string().max(120), value: z.string().max(120).nullable().optional() })).max(20),
      controls: z.array(z.string().max(120)).max(200),
      /** Paths of links inside the project (result cards and the like), query and hash dropped. */
      project_links: z.array(z.string().max(200)).max(50).optional(),
      /** Visible images and videos on the page, by tag. */
      media: z.object({ img: z.number().int().min(0), video: z.number().int().min(0) }).optional(),
      /** Large visible images and videos: source (values that are not ids redacted), alt text and the nearest labelled or clickable ancestor. */
      media_items: z
        .array(
          z.object({
            tag: z.string().max(10),
            src: z.string().max(300),
            alt: z.string().max(200),
            width: z.number(),
            height: z.number(),
            ancestors: z.array(z.string().max(300)).max(6),
          }),
        )
        .max(30)
        .optional(),
      /** Structure of the first result tiles: tags and attributes only, long values redacted. */
      tile_outlines: z.array(z.string().max(6000)).max(3).optional(),
      /** Visible headings and tabs, to tell which view or panel is showing. */
      headings: z.array(z.string().max(200)).max(50).optional(),
      /** Text of each visible dialog or popover, email addresses redacted. */
      dialogs: z.array(z.string().max(3000)).max(5).optional(),
      /** Structure of the first open dialog: tags and attributes only, long values redacted. */
      dialog_outlines: z.array(z.string().max(6000)).max(1).optional(),
      /** Structure of the visible prompt boxes, so mentions and chips can be read. */
      composer_outline: z.array(z.string().max(4000)).max(2).optional(),
      /** Controls pressed, in order, before the page was read (a survey); empty for a plain check. */
      opened: z.array(z.string().max(200)).max(8).optional(),
    })
    .optional(),
  /** True when every required control was found and Flow shows no warning. */
  ok: z.boolean(),
  summary: z.string().max(2000),
});
export type SelfCheckReport = z.infer<typeof SelfCheckReportSchema>;

/**
 * Names of controls a survey presses, in order, before reading the page: tabs,
 * menus and panels to look inside. Anything that could make, change or remove
 * content is refused here and again in the extension.
 */
export const SURVEY_FORBIDDEN = /generat|submit|send|delete|remove|trash|download|upload|share|publish|sign out|log out|^(create|save|done|ok|confirm|apply|continue)$/i;
/**
 * Survey steps, in order: a control name to press, `type:<text>` to type into
 * the prompt box (never submitted), `tile:<title>` to open a grid tile's
 * detail page, or `key:Escape` to close a menu.
 */
export const SurveyOpenSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((step) => /^(type:|tile:|key:Escape$)/.test(step) || !SURVEY_FORBIDDEN.test(step), 'a survey only opens views and panels'),
  )
  .max(8);

/** Either a report, or why the extension could not produce one (no tab, unreachable content script). */
export const SelfCheckResultBodySchema = z
  .strictObject({
    report: SelfCheckReportSchema.nullable(),
    error: z.string().max(2000).nullable(),
  })
  .refine((body) => (body.report === null) !== (body.error === null), { message: 'Send a report or an error, not both' });
export type SelfCheckResultBody = z.infer<typeof SelfCheckResultBodySchema>;
