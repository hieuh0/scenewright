import type {
  AgentBatchItemSpec,
  FlowAspect,
  FlowAssetRef,
  ObservedMedia,
  VerificationMode,
} from './flow-job.js';

/** Largest Flow Agent batch; 10 is the size verified in the 03/12 survey. */
export const AGENT_BATCH_MAX = 10;

export class AgentBatchError extends Error {
  override name = 'AgentBatchError';
}

/**
 * Collapse whitespace so a prompt fits on one line of the agent message and so
 * the prompt Flow shows on the detail page compares equal to the queued one.
 */
export function normalizePrompt(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export interface AgentBatchInputItem {
  job_id: string;
  prompt: string;
  /** Reference images for the entities this prompt depicts. */
  references: FlowAssetRef[];
}

export interface AgentBatchInput {
  items: AgentBatchInputItem[];
  aspect: FlowAspect;
  model_label: string;
}

export interface ComposedAgentBatch {
  message: string;
  items: AgentBatchItemSpec[];
}

const quote = (title: string): string => JSON.stringify(title);

function checkReferences(items: AgentBatchInputItem[]): Map<string, string> {
  const titleByName = new Map<string, string>();
  const nameByTitle = new Map<string, string>();
  for (const item of items) {
    for (const ref of item.references) {
      const title = ref.title.trim();
      if (!title) throw new AgentBatchError(`Reference for "${ref.name}" has no Flow title`);
      const knownTitle = titleByName.get(ref.name);
      if (knownTitle !== undefined && knownTitle !== title) {
        throw new AgentBatchError(`"${ref.name}" maps to two reference titles: ${quote(knownTitle)} and ${quote(title)}`);
      }
      const knownName = nameByTitle.get(title.toLowerCase());
      if (knownName !== undefined && knownName !== ref.name) {
        throw new AgentBatchError(`Reference title ${quote(title)} is shared by "${knownName}" and "${ref.name}"`);
      }
      titleByName.set(ref.name, title);
      nameByTitle.set(title.toLowerCase(), ref.name);
    }
  }
  return titleByName;
}

/**
 * Build the single message sent to Flow Agent for a batch: the exact image
 * count, verbatim prompts P1..Pn, explicit settings, no extras, and the
 * mapping from each character to the title of its reference image in the
 * Flow project (Flow Agent finds references by title).
 */
export function composeAgentBatchMessage(input: AgentBatchInput): ComposedAgentBatch {
  const { items, aspect } = input;
  const model = input.model_label.trim();
  if (items.length === 0) throw new AgentBatchError('A batch needs at least one prompt');
  if (items.length > AGENT_BATCH_MAX) {
    throw new AgentBatchError(`A batch holds at most ${AGENT_BATCH_MAX} prompts, got ${items.length}`);
  }
  if (!model) throw new AgentBatchError('A batch needs a model label');

  const seen = new Set<string>();
  const specs: AgentBatchItemSpec[] = items.map((item, index) => {
    const prompt = normalizePrompt(item.prompt);
    if (!prompt) throw new AgentBatchError(`Prompt for job ${item.job_id} is empty`);
    // Results are matched back to jobs by prompt, so prompts must be unique.
    if (seen.has(prompt)) throw new AgentBatchError(`Duplicate prompt in batch: ${prompt.slice(0, 80)}`);
    seen.add(prompt);
    const titles = [...new Set(item.references.map((ref) => ref.title.trim()))];
    return { key: `P${index + 1}`, job_id: item.job_id, prompt, reference_titles: titles };
  });
  const titleByName = checkReferences(items);

  const n = specs.length;
  const lines = [
    `Generate exactly ${n} image${n === 1 ? '' : 's'}: one image for each prompt P1 to P${n} below, and nothing else.`,
    '',
    'Rules:',
    '- Use every prompt exactly as written, word for word. Do not rewrite, shorten, translate, merge or add to any prompt.',
    `- Model: ${model}. Aspect ratio: ${aspect}. 1 output per prompt (${n} image${n === 1 ? '' : 's'} in total).`,
    '- Do not create extra images, variations or retries.',
    titleByName.size > 0
      ? '- Attach only the reference images listed for a prompt, using the existing images in this project with exactly these titles. Do not upload or generate new reference images.'
      : '- Do not attach any reference images.',
    '- Do not ask for confirmation.',
  ];
  if (titleByName.size > 0) {
    lines.push('', 'Reference images (existing images in this project, by title):');
    for (const [name, title] of titleByName) lines.push(`- ${name}: ${quote(title)}`);
  }
  lines.push('', 'Prompts:');
  for (const spec of specs) {
    const refs = spec.reference_titles.length
      ? `references: ${spec.reference_titles.map(quote).join(', ')}`
      : 'no references';
    lines.push(`${spec.key} [${refs}]: ${spec.prompt}`);
  }
  return { message: lines.join('\n'), items: specs };
}

/** True when width x height has the requested aspect, within a small tolerance. */
export function matchesAspect(width: number | null, height: number | null, aspect: FlowAspect, tolerance = 0.03): boolean {
  if (!width || !height) return false;
  const target = aspect === '9:16' ? 9 / 16 : 16 / 9;
  return Math.abs(width / height - target) / target <= tolerance;
}

export interface ExpectedBatchItem {
  key: string;
  job_id: string;
  prompt: string;
  reference_count: number;
  /** Flow characters the prompt mentions; Flow may or may not list them among its ingredients. */
  mentioned_count?: number;
  aspect: FlowAspect;
}

/** A prompt as Flow shows it once its `@<name>` mentions became chips: the `@` before a word dropped. */
function withoutMentionSigns(prompt: string): string {
  return prompt.replace(/(^|[^\p{L}\p{N}_.])@(?=[\p{L}\p{N}])/gu, '$1');
}

export interface BatchVerification {
  /** Results that passed every enabled check, one per job. */
  matched: { key: string; job_id: string; media: ObservedMedia }[];
  /** A result for the prompt exists but fails a check (references, aspect). */
  mismatched: { key: string; job_id: string; media: ObservedMedia; problems: string[] }[];
  /** Flow shows the prompt's result as failed (for example a policy rejection). */
  failed: { key: string; job_id: string; media: ObservedMedia }[];
  /** No result carries this prompt. */
  missing: { key: string; job_id: string }[];
  /** Results that belong to no job, or a second result for the same prompt. Never deleted. */
  extras: { media: ObservedMedia; reason: 'unknown_prompt' | 'duplicate' }[];
}

/**
 * Compare what Flow Agent produced with what the batch asked for. Flow Agent is
 * an AI, so nothing it says is trusted: every job needs its own result whose
 * detail page shows the prompt verbatim. In `text` and `text+vision` modes the
 * ingredient count and the image aspect are checked too; `off` only maps
 * results to jobs by prompt.
 */
export function verifyAgentBatch(
  expected: ExpectedBatchItem[],
  observed: ObservedMedia[],
  mode: VerificationMode,
): BatchVerification {
  const byPrompt = new Map(expected.map((item) => [normalizePrompt(item.prompt), item]));
  for (const item of expected) {
    const shown = normalizePrompt(withoutMentionSigns(item.prompt));
    if (!byPrompt.has(shown)) byPrompt.set(shown, item);
  }
  const taken = new Set<string>();
  const result: BatchVerification = { matched: [], mismatched: [], failed: [], missing: [], extras: [] };

  for (const media of observed) {
    const item = media.prompt === null ? undefined : byPrompt.get(normalizePrompt(media.prompt));
    if (!item) {
      result.extras.push({ media, reason: 'unknown_prompt' });
      continue;
    }
    if (taken.has(item.job_id)) {
      result.extras.push({ media, reason: 'duplicate' });
      continue;
    }
    taken.add(item.job_id);
    if (media.status === 'failed') {
      result.failed.push({ key: item.key, job_id: item.job_id, media });
      continue;
    }
    const problems: string[] = [];
    if (mode !== 'off') {
      const count = media.ingredient_count;
      const mentions = item.mentioned_count ?? 0;
      if (count === null || count < item.reference_count || count > item.reference_count + mentions) {
        const wanted = mentions ? `${item.reference_count}-${item.reference_count + mentions}` : `${item.reference_count}`;
        problems.push(`expected ${wanted} reference image(s), found ${count ?? 'unknown'}`);
      }
      if (!matchesAspect(media.width, media.height, item.aspect)) {
        problems.push(`expected aspect ${item.aspect}, got ${media.width ?? '?'}x${media.height ?? '?'}`);
      }
    }
    if (problems.length) result.mismatched.push({ key: item.key, job_id: item.job_id, media, problems });
    else result.matched.push({ key: item.key, job_id: item.job_id, media });
  }

  for (const item of expected) {
    if (!taken.has(item.job_id)) result.missing.push({ key: item.key, job_id: item.job_id });
  }
  return result;
}
