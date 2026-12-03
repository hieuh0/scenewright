import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import { CliRoleSchema, RoleEntrySchema } from '@scenewright/shared';
import type { CliProvider, CliRole, RoleEntry } from '@scenewright/shared';
import { getState, setState } from '../repositories/app-state-repository.js';
import { CommandNotFoundError, runProcess, type ProcessRunner } from '../media/process.js';

/**
 * Which AI CLI does which job, ported from Flow Kit's services/cli_providers.py.
 * The three CLIs disagree on flags, effort ladders and model validation, so
 * those differences live here. Role choices persist in `app_state`.
 */
export const PROVIDER_BINARIES: Record<CliProvider, string | null> = {
  claude: 'claude',
  agy: 'agy',
  codex: 'codex',
  manual: null,
};

/** Effort levels each CLI accepts (agy's help says low|medium|high). */
export const PROVIDER_EFFORTS: Record<CliProvider, readonly string[]> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  agy: ['low', 'medium', 'high'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max'],
  manual: [],
};

/** agy model slugs carry their effort (gemini-3.8-flash-low): model and effort are exclusive. */
export const PROVIDER_MODEL_ENCODES_EFFORT: Record<CliProvider, boolean> = { claude: false, agy: true, codex: false, manual: false };

/** agy rejects models outside `agy models`; claude and codex accept newer slugs than any list. */
export const PROVIDER_CATALOG_IS_AUTHORITATIVE: Record<CliProvider, boolean> = { claude: false, agy: true, codex: false, manual: false };

export const ROLES: Record<CliRole, { label: string; description: string }> = {
  video_review: { label: 'Video Review', description: 'Vision analysis of contact sheets during scene video review' },
  seo_writer: { label: 'SEO Writer', description: 'Writes YouTube titles, description copy, hashtags and tags' },
};

export const DEFAULT_PROVIDER: CliProvider = 'claude';
const STATE_KEY = 'cli_roles';

export interface ModelInfo {
  id: string;
  label: string;
  efforts?: string[];
}

const CLAUDE_ALIASES: ModelInfo[] = [
  { id: 'fable', label: 'Fable' },
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
];

function storedRoles(db: Database): Partial<Record<CliRole, unknown>> {
  const raw = getState(db, STATE_KEY);
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return typeof value === 'object' && value !== null ? (value) : {};
  } catch {
    return {};
  }
}

/**
 * The provider, model and effort a role runs on. Never throws: an unusable
 * stored entry falls back to the default provider, and an effort the provider
 * does not accept is dropped, rather than failing seconds later in the CLI.
 */
export function resolveRole(db: Database, role: CliRole): RoleEntry {
  const parsed = RoleEntrySchema.safeParse(storedRoles(db)[role] ?? { provider: DEFAULT_PROVIDER });
  if (!parsed.success) return { provider: DEFAULT_PROVIDER, model: null, effort: null };
  const entry = parsed.data;
  const effort = entry.effort && PROVIDER_EFFORTS[entry.provider].includes(entry.effort) ? entry.effort : null;
  return { ...entry, effort };
}

export function currentRoles(db: Database): Record<CliRole, RoleEntry> {
  return Object.fromEntries(CliRoleSchema.options.map((role) => [role, resolveRole(db, role)])) as Record<CliRole, RoleEntry>;
}

export class RoleConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoleConfigError';
  }
}

export interface ProviderEnv {
  /** Whether a binary is on PATH. */
  hasBinary: (binary: string) => Promise<boolean>;
  listModels: (provider: CliProvider) => Promise<ModelInfo[]>;
}

/** Check one role entry against what its provider accepts. Throws RoleConfigError. */
export async function validateRoleEntry(role: CliRole, entry: RoleEntry, env: ProviderEnv): Promise<RoleEntry> {
  const { provider, model, effort } = entry;
  const binary = PROVIDER_BINARIES[provider];
  if (binary !== null && !(await env.hasBinary(binary))) {
    throw new RoleConfigError(`'${binary}' binary not found on PATH; install it first`);
  }
  if (provider === 'manual' && (model || effort)) {
    throw new RoleConfigError("The 'manual' reviewer takes no model or effort; clear both fields");
  }
  if (!CliRoleSchema.options.includes(role)) {
    throw new RoleConfigError(`Unknown role '${role}'`);
  }
  if (effort !== null && !PROVIDER_EFFORTS[provider].includes(effort)) {
    throw new RoleConfigError(`Effort '${effort}' is not supported by ${provider}. Supported: ${PROVIDER_EFFORTS[provider].join(', ')}`);
  }
  if (model !== null && effort !== null && PROVIDER_MODEL_ENCODES_EFFORT[provider]) {
    throw new RoleConfigError(`${provider} encodes the effort in the model name, so '${model}' and effort '${effort}' cannot both be set`);
  }
  if (model !== null && PROVIDER_CATALOG_IS_AUTHORITATIVE[provider]) {
    // An empty catalog means the listing failed, not that no models exist.
    const known = await env.listModels(provider);
    if (known.length > 0 && !known.some((m) => m.id === model)) {
      throw new RoleConfigError(`Unknown ${provider} model '${model}'. Known: ${known.map((m) => m.id).join(', ')}`);
    }
  }
  return entry;
}

export function saveRoles(db: Database, updates: Partial<Record<CliRole, RoleEntry>>): Record<CliRole, RoleEntry> {
  const merged = { ...currentRoles(db), ...updates };
  setState(db, STATE_KEY, JSON.stringify(merged));
  return currentRoles(db);
}

/** Parse `agy models`: a header line, then `<id>\t<label>` rows. */
export function parseAgyModels(stdout: string): ModelInfo[] {
  const models: ModelInfo[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.includes('\t')) continue;
    const [slug = '', label = ''] = line.split('\t', 2).map((part) => part.trim());
    if (slug) models.push({ id: slug, label: label || slug });
  }
  return models;
}

interface CodexCacheEntry {
  slug?: unknown;
  display_name?: unknown;
  visibility?: unknown;
  supported_reasoning_levels?: unknown;
}

/** Codex's own catalog cache; `codex models` is interactive and cannot run headless. */
export function parseCodexModelsCache(raw: string): ModelInfo[] {
  const data = JSON.parse(raw) as { models?: CodexCacheEntry[] };
  const models: ModelInfo[] = [];
  for (const entry of data.models ?? []) {
    if (entry.visibility !== 'list' || typeof entry.slug !== 'string' || !entry.slug) continue;
    const levels = Array.isArray(entry.supported_reasoning_levels) ? (entry.supported_reasoning_levels as unknown[]) : [];
    const efforts = levels
      .map((level) => (typeof level === 'object' && level !== null ? (level as { effort?: unknown }).effort : undefined))
      .filter((effort): effort is string => typeof effort === 'string');
    models.push({ id: entry.slug, label: typeof entry.display_name === 'string' ? entry.display_name : entry.slug, efforts });
  }
  return models;
}

const CATALOG_TTL_MS = 5 * 60 * 1000;

/** Live provider environment: PATH lookups and model catalogs, cached for five minutes. */
export class ProviderCatalog implements ProviderEnv {
  private readonly cache = new Map<CliProvider, { at: number; models: ModelInfo[] }>();

  constructor(
    private readonly runner: ProcessRunner = runProcess,
    private readonly codexCachePath: string = join(homedir(), '.codex', 'models_cache.json'),
  ) {}

  async hasBinary(binary: string): Promise<boolean> {
    try {
      const result = await this.runner('which', [binary], { timeoutMs: 5000 });
      return result.code === 0 && result.stdout.trim() !== '';
    } catch (error) {
      if (error instanceof CommandNotFoundError) return false;
      throw error;
    }
  }

  async listModels(provider: CliProvider, force = false): Promise<ModelInfo[]> {
    const hit = this.cache.get(provider);
    if (!force && hit && Date.now() - hit.at < CATALOG_TTL_MS) return [...hit.models];
    const binary = PROVIDER_BINARIES[provider];
    if (binary === null || !(await this.hasBinary(binary))) return [];
    let models: ModelInfo[];
    try {
      if (provider === 'agy') {
        const result = await this.runner('agy', ['models'], { timeoutMs: 30_000 });
        models = result.code === 0 ? parseAgyModels(result.stdout) : [];
      } else if (provider === 'codex') {
        models = parseCodexModelsCache(await readFile(this.codexCachePath, 'utf8'));
      } else {
        models = [...CLAUDE_ALIASES];
      }
    } catch {
      return [];
    }
    if (models.length > 0) this.cache.set(provider, { at: Date.now(), models });
    return [...models];
  }
}
