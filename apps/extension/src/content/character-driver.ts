import type { ClickJobSpec, JobErrorCode } from '@scenewright/shared';
import { CONTROL_SELECTOR, TEXTBOX_SELECTOR, boxText, findAll, isVisible, nameOf, press, typeInto } from '../flow/dom.js';
import { FlowUiError, type FlowPage } from '../flow/flow-page.js';
import { ensureProjectGrid, failureFor, guard, type DriverHost } from './driver-host.js';

const PAGE_MS = 15_000;
/** Flow draws the character's picture before it can be saved. */
const PICTURE_MS = 180_000;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

class CharacterRun {
  phase: 'prepare' | 'after_submit' = 'prepare';
  constructor(
    readonly page: FlowPage,
    readonly host: DriverHost,
    readonly spec: ClickJobSpec,
  ) {}

  guard(): void {
    guard(this.page, this.host, { job_id: this.spec.job_id, batch_id: null });
  }

  fail(code: JobErrorCode, message: string): void {
    this.host.send({ type: 'job.failed', job_id: this.spec.job_id, code, message, failure_text: null });
  }

  sleep(ms: number): Promise<void> {
    return this.host.clock.sleep(ms);
  }

  visible(): string {
    return this.page
      .visibleNames()
      .slice(0, 60)
      .map((name) => JSON.stringify(name.slice(0, 60)))
      .join(', ');
  }

  textbox(pattern: RegExp, what: string): HTMLElement {
    const box = findAll(this.page.doc, TEXTBOX_SELECTOR, pattern)[0];
    if (!box) throw new FlowUiError(`${what} not found; visible: ${this.visible()}`);
    return box;
  }
}

/** From the project grid to an empty new-character page. */
async function openNewCharacter(run: CharacterRun): Promise<void> {
  const { page } = run;
  const l = page.labels.character;
  press(page.one(CONTROL_SELECTOR, l.nav, 'Characters entry'));
  const describing = () => page.onCharacterPage() === '' && findAll(page.doc, TEXTBOX_SELECTOR, l.describe).length > 0;
  // A project without characters opens the new-character page straight away.
  if (await page.waitFor(describing, 5000)) return;
  const start = findAll(page.doc, CONTROL_SELECTOR, l.newCharacter)[0];
  if (!start) throw new FlowUiError(`No way to start a new character; visible: ${run.visible()}`);
  press(start);
  if (!(await page.waitFor(describing, PAGE_MS))) throw new FlowUiError(`The new-character page did not open; visible: ${run.visible()}`);
}

async function fill(run: CharacterRun, pattern: RegExp, what: string, text: string): Promise<void> {
  const box = run.textbox(pattern, what);
  typeInto(box, text);
  await run.sleep(300);
  if (boxText(box) !== text.replace(/\s+/g, ' ').trim()) throw new FlowUiError(`${what} did not take the text`);
}

async function chooseVoice(run: CharacterRun, voice: string, style: string | null): Promise<void> {
  const { page } = run;
  const l = page.labels.character;
  press(page.one(CONTROL_SELECTOR, l.selectVoice, 'Select a voice button'));
  const dialogOpen = () => [...page.doc.querySelectorAll('h1, h2, h3, [role="heading"]')].some((el) => isVisible(el) && l.voiceDialog.test(nameOf(el)));
  if (!(await page.waitFor(dialogOpen, PAGE_MS))) throw new FlowUiError(`The voice list did not open; visible: ${run.visible()}`);
  // Entries read "voice_selection <Name> <description>" (seen 04/12).
  const entry = new RegExp(`^(voice_selection )?${escapeRegExp(voice)}(\\s|$)`);
  let options = findAll(page.doc, CONTROL_SELECTOR, entry);
  if (options.length === 0) {
    const search = [...findAll(page.doc, TEXTBOX_SELECTOR, l.voiceSearch)].pop();
    if (search) {
      typeInto(search, voice);
      options = (await page.waitFor(() => {
        const found = findAll(page.doc, CONTROL_SELECTOR, entry);
        return found.length ? found : null;
      }, 5000)) ?? [];
    }
  }
  if (options.length !== 1) throw new FlowUiError(`Voice "${voice}": expected 1 match, found ${options.length}; visible: ${run.visible()}`);
  press(options[0] as HTMLElement);
  await run.sleep(500);
  if (style) await fill(run, l.voicePerformance, 'Voice performance box', style);
  press(page.one(CONTROL_SELECTOR, l.addToCharacter, 'Add to character button'));
  if (!(await page.waitFor(() => !dialogOpen(), PAGE_MS))) throw new FlowUiError('The voice list stayed open after "Add to character"');
}

/**
 * The `character` job: make a Flow character from the entity's reference
 * image (Add from project), give it its name, personality and voice, and save
 * it with Done. Picking the image creates the character in Flow at once, so
 * the server records the intent first and nothing here is ever retried.
 */
export async function runCharacterJob(page: FlowPage, host: DriverHost, spec: ClickJobSpec): Promise<void> {
  const run = new CharacterRun(page, host, spec);
  const character = spec.character;
  try {
    if (!character || !spec.source) throw new FlowUiError('Character job without a character or a reference image');
    await ensureProjectGrid(page, spec.flow_project_url);
    run.guard();
    await openNewCharacter(run);
    run.guard();

    const decision = await host.submitIntent({ type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    if (!decision.allowed) return;
    run.phase = 'after_submit';
    run.guard();
    await page.attachAsset(page.one(CONTROL_SELECTOR, page.labels.character.addFromProject, 'Add from project button'), spec.source.title);
    host.send({ type: 'job.submitted', job_id: spec.job_id, accepted: true });

    const id = await page.waitFor(() => page.onCharacterPage() || null, PAGE_MS);
    if (!id) throw new FlowUiError(`Flow did not open a character page for the picked image; visible: ${run.visible()}`);
    const l = page.labels.character;
    const pictured = await page.waitFor(() => {
      run.guard();
      return [...page.doc.querySelectorAll('img')].some((img) => isVisible(img) && l.generatedImageAlt.test(img.alt));
    }, PICTURE_MS, 1000);
    if (!pictured) throw new FlowUiError(`Flow did not draw the character's picture within ${PICTURE_MS / 1000}s`);

    await fill(run, l.name, 'Character name box', character.name);
    if (character.personality) await fill(run, l.personality, 'Character personality box', character.personality);
    if (character.voice) await chooseVoice(run, character.voice, character.voice_style);
    run.guard();
    press(page.one(CONTROL_SELECTOR, l.done, 'Done button'));
    await run.sleep(2000);
    run.guard();
    host.send({ type: 'job.character_saved', job_id: spec.job_id, flow_character_id: id, name: character.name, voice: character.voice });
    await page.backToGrid(spec.flow_project_url).catch(() => undefined);
  } catch (error) {
    const failure = failureFor(error, run.phase);
    if (!failure) return;
    const where = page.onCharacterPage();
    // After the pick Flow holds a (draft) character: say where, so a person can finish or remove it.
    const hint = run.phase === 'after_submit' ? ` The character was started in Flow${where ? ` (${where})` : ''}; finish or remove it there before queueing it again.` : '';
    run.fail(run.phase === 'after_submit' ? 'NOT_ACCEPTED' : failure.code, `${failure.message}${hint}`);
  }
}
