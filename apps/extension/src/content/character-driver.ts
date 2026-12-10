import { normalizePrompt, type CharacterView, type ClickJobSpec, type JobErrorCode, type ServedFile } from '@scenewright/shared';
import { CONTROL_SELECTOR, TEXTBOX_SELECTOR, boxText, findAll, isVisible, nameOf, press, textOf, typeInto } from '../flow/dom.js';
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
  // Flow keeps a character field once it loses focus (a typed name was lost on reload otherwise, 04/12).
  box.dispatchEvent(new Event('change', { bubbles: true }));
  box.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  box.blur();
  box.dispatchEvent(new FocusEvent('blur'));
  await run.sleep(500);
  if (boxText(box) !== text.replace(/\s+/g, ' ').trim()) throw new FlowUiError(`${what} did not take the text`);
}

async function chooseVoice(run: CharacterRun, voice: string, style: string | null, characterName: string): Promise<void> {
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
  // The first pick gives the character the voice and closes the list (seen 04/12); the page
  // then shows a voice button named after it, which reopens the list with the performance box.
  const chosen = new RegExp(`^(voice_selection )?${escapeRegExp(voice)}$`, 'i');
  const voiceButton = () => findAll(page.doc, CONTROL_SELECTOR, l.voiceSet).find((el) => !el.closest('[role="dialog"]'));
  const applied = () => !dialogOpen() && voiceButton() !== undefined;
  if (await page.waitFor(() => !dialogOpen() && findAll(page.doc, CONTROL_SELECTOR, chosen).length > 0, 3000)) {
    if (!style) return;
    press(page.one(CONTROL_SELECTOR, chosen, `Voice button "${voice}"`));
    if (!(await page.waitFor(dialogOpen, PAGE_MS))) throw new FlowUiError(`The voice list did not reopen; visible: ${run.visible()}`);
  }
  if (style) {
    await fill(run, l.voicePerformance, 'Voice performance box', style);
    // The note makes a new voice: name it after the character and save it.
    const save = await page.waitFor(() => findAll(page.doc, CONTROL_SELECTOR, l.saveNewVoice)[0], 5000);
    if (save) {
      if (findAll(page.doc, TEXTBOX_SELECTOR, l.voiceName).length) await fill(run, l.voiceName, 'Voice name box', `${characterName} voice`);
      press(findAll(page.doc, CONTROL_SELECTOR, l.saveNewVoice)[0] ?? save);
      await page.waitFor(() => applied() || findAll(page.doc, CONTROL_SELECTOR, l.addToCharacter)[0], 60_000, 500);
    }
  }
  const add = findAll(page.doc, CONTROL_SELECTOR, l.addToCharacter)[0];
  if (add && dialogOpen()) press(add);
  if (!(await page.waitFor(applied, 60_000, 500))) throw new FlowUiError(`The voice "${voice}" was not given to the character; visible: ${run.visible()}`);
}

/**
 * The picture slots under the character's big picture (seen 04/12): "Portrait"
 * is filled with the character's picture as soon as Flow draws it; "Create
 * body" is an empty slot until pressed. A filled slot shows a thumbnail.
 */
function filledSlots(run: CharacterRun): HTMLElement[] {
  return [...run.page.doc.querySelectorAll<HTMLElement>('flow-slot-chip-button')].filter(
    (slot) => isVisible(slot) && [...slot.querySelectorAll('img')].some((img) => isVisible(img) && img.getAttribute('src')),
  );
}

/** Filled picture slots other than Portrait (the body views); the Portrait one may still be filling in. */
function bodyCount(run: CharacterRun): number {
  return filledSlots(run).filter((slot) => !run.page.labels.character.portrait.test(textOf(slot).trim())).length;
}

/** Wait for one more body view than `before`, then let it settle. */
async function awaitBody(run: CharacterRun, before: number, how: string): Promise<void> {
  const drawn = await run.page.waitFor(
    () => {
      run.guard();
      return bodyCount(run) > before;
    },
    PICTURE_MS,
    1000,
  );
  if (!drawn) throw new FlowUiError(`Flow did not ${how} the body picture within ${PICTURE_MS / 1000}s; visible: ${run.visible()}`);
  await run.sleep(3000);
  run.host.send({ type: 'job.status', job_id: run.spec.job_id, percent: null });
}

/** "Create body", then Upload in the empty Body slot (seen 10/12): the uploaded picture becomes the body view. */
async function uploadBody(run: CharacterRun, file: File): Promise<void> {
  const { page } = run;
  const l = page.labels.character;
  run.guard();
  const before = bodyCount(run);
  press(page.one(CONTROL_SELECTOR, l.createBody, 'Create body button'));
  const upload = await page.waitFor(() => findAll(page.doc, CONTROL_SELECTOR, l.upload)[0] ?? null, PAGE_MS, 500);
  if (!upload) throw new FlowUiError(`"Create body" showed no Upload button; visible: ${run.visible()}`);
  await page.uploadThrough(upload, file);
  await awaitBody(run, before, 'take');
}

/**
 * Make sure the character has the asked view. The portrait is the picture Flow
 * draws for every character: it is only checked, never pressed. "Create body"
 * draws a body view with the character's image model, which costs no credits;
 * it is done once one more slot holds a picture.
 */
async function makeView(run: CharacterRun, view: CharacterView): Promise<void> {
  const { page } = run;
  const l = page.labels.character;
  run.guard();
  if (view === 'portrait') {
    const shown = await page.waitFor(() => filledSlots(run).some((slot) => l.portrait.test(textOf(slot).trim())), PICTURE_MS, 1000);
    if (!shown) throw new FlowUiError(`The character has no Portrait picture; visible: ${run.visible()}`);
    return;
  }
  const prompt = run.spec.character?.body_prompt;
  if (!prompt) throw new FlowUiError('A body view needs a body_prompt');
  const before = bodyCount(run);
  // "Create body" opens a prompt box for the body and outfit, with the portrait attached (seen 04/12).
  press(page.one(CONTROL_SELECTOR, l.createBody, 'Create body button'));
  const box = await page.waitFor(() => findAll(page.doc, TEXTBOX_SELECTOR, l.bodyPrompt)[0] ?? null, PAGE_MS, 500);
  if (!box) throw new FlowUiError(`"Create body" opened no body prompt box; visible: ${run.visible()}`);
  typeInto(box, prompt);
  await run.sleep(500);
  if (boxText(box) !== normalizePrompt(prompt)) throw new FlowUiError('The body prompt box did not take the text');
  run.guard();
  const click = await run.host.realClick('submit');
  if (!click.ok) throw new FlowUiError(`Start generation for the body failed: ${click.message}`);
  await awaitBody(run, before, 'draw');
}

/**
 * Move the open character page's character to Flow's trash (restorable from
 * there). Confirms if Flow asks; true once the page is gone.
 */
async function trashOpenCharacter(run: CharacterRun): Promise<boolean> {
  const { page } = run;
  const l = page.labels.character;
  const id = page.onCharacterPage();
  if (!id) return false;
  press(page.one(CONTROL_SELECTOR, l.moveToTrash, 'Move to trash button'));
  await run.sleep(1500);
  const confirm = [...page.doc.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')]
    .filter(isVisible)
    .flatMap((dialog) => findAll(dialog, CONTROL_SELECTOR, l.confirmTrash));
  if (confirm[0]) press(confirm[0]);
  return (await page.waitFor(() => page.onCharacterPage() !== id, PAGE_MS)) === true;
}

/** Open each card named `name` in the Characters list until the one with `id`, then trash it. */
async function discardCharacter(run: CharacterRun, id: string, name: string): Promise<void> {
  const { page, spec } = run;
  const l = page.labels.character;
  const cards = () =>
    [...page.doc.querySelectorAll<HTMLElement>('flow-grid-tile-container[role="group"]')].filter((card) => isVisible(card) && card.getAttribute('aria-label') === name);
  const seen: string[] = [];
  for (let index = 0; index < 10; index += 1) {
    run.guard();
    await page.backToGrid(spec.flow_project_url);
    press(page.one(CONTROL_SELECTOR, l.nav, 'Characters entry'));
    const list = await page.waitFor(() => (cards().length > index ? cards() : null), PAGE_MS);
    if (!list) break;
    const card = list[index] as HTMLElement;
    press((card.querySelector('img') as HTMLElement | null) ?? card);
    const opened = await page.waitFor(() => page.onCharacterPage() || null, PAGE_MS);
    if (!opened) throw new FlowUiError(`The card "${name}" did not open a character page; visible: ${run.visible()}`);
    if (opened !== id) {
      seen.push(opened);
      continue;
    }
    run.guard();
    // Once trashed it cannot be found again: record the intent so a lost answer is never re-run.
    const decision = await run.host.submitIntent({ type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    if (!decision.allowed) return;
    run.phase = 'after_submit';
    if (!(await trashOpenCharacter(run))) throw new FlowUiError(`"${name}" (${id}) stayed after Move to trash; visible: ${run.visible()}`);
    run.host.send({ type: 'job.character_discarded', job_id: spec.job_id, flow_character_id: id });
    await page.backToGrid(spec.flow_project_url).catch(() => undefined);
    return;
  }
  throw new FlowUiError(`No character card "${name}" opens ${id}${seen.length ? ` (cards with that name open ${seen.join(', ')})` : ''}`);
}

/**
 * The `character` job: make a Flow character from an uploaded portrait (the
 * new-character page's Upload), else the entity's reference image (Add from
 * project), else its look typed into "Describe your character…"; upload a
 * body picture into the Body slot or draw any extra views it asks for
 * (Portrait, Create body); give it its name, personality and voice, and save
 * it with Done. Handing Flow the picture creates the character at once, so
 * the server records the intent first and nothing here is ever retried.
 */
export async function runCharacterJob(page: FlowPage, host: DriverHost, spec: ClickJobSpec): Promise<void> {
  const run = new CharacterRun(page, host, spec);
  const character = spec.character;
  try {
    if (character?.discard_id) {
      await ensureProjectGrid(page, spec.flow_project_url);
      run.guard();
      await discardCharacter(run, character.discard_id, character.name);
      return;
    }
    if (!character || (!character.portrait_file && !spec.source && !character.describe)) {
      throw new FlowUiError('Character job without a character, a portrait to upload, a reference image or a look to draw');
    }
    // Fetch the pictures to upload before anything starts in Flow.
    const fetched = async (file: ServedFile | null | undefined) =>
      file ? new File([await host.fetchUpload(file.file_url)], file.file_name, { type: file.mime }) : null;
    const portrait = await fetched(character.portrait_file);
    const body = await fetched(character.body_file);
    await ensureProjectGrid(page, spec.flow_project_url);
    run.guard();
    await openNewCharacter(run);
    run.guard();

    if (!portrait && !spec.source) {
      // No picture: Flow draws the character from its look (seen 04/12: "Describe your character…").
      const box = run.textbox(page.labels.character.describe, 'Describe your character box');
      typeInto(box, character.describe!);
      await run.sleep(500);
      if (boxText(box) !== normalizePrompt(character.describe!)) throw new FlowUiError('The character description box did not take the text');
    }
    const decision = await host.submitIntent({ type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    if (!decision.allowed) return;
    run.phase = 'after_submit';
    run.guard();
    if (portrait) {
      await page.uploadThrough(page.one(CONTROL_SELECTOR, page.labels.character.upload, 'Upload button'), portrait);
    } else if (spec.source) {
      await page.attachAsset(page.one(CONTROL_SELECTOR, page.labels.character.addFromProject, 'Add from project button'), spec.source.title);
    } else {
      const click = await host.realClick('submit');
      if (!click.ok) {
        run.fail(click.code, click.message);
        return;
      }
    }
    host.send({ type: 'job.submitted', job_id: spec.job_id, accepted: true });

    // Drawing from a description, or taking an upload, may take as long as the picture itself before the page opens.
    const from = portrait ? 'uploaded portrait' : spec.source ? 'picked image' : 'description';
    const id = await page.waitFor(() => page.onCharacterPage() || null, spec.source && !portrait ? PAGE_MS : PICTURE_MS, 1000);
    if (!id) throw new FlowUiError(`Flow did not open a character page for the ${from}; visible: ${run.visible()}`);
    const l = page.labels.character;
    // The picture shows as the big image and in the Portrait slot (an upload's image alt is not Flow's own).
    const pictured = await page.waitFor(() => {
      run.guard();
      return (
        [...page.doc.querySelectorAll('img')].some((img) => isVisible(img) && l.generatedImageAlt.test(img.alt)) ||
        filledSlots(run).some((slot) => l.portrait.test(textOf(slot).trim()))
      );
    }, PICTURE_MS, 1000);
    if (!pictured) throw new FlowUiError(`Flow did not show the character's picture from the ${from} within ${PICTURE_MS / 1000}s`);
    const asked = character.views ?? [];
    for (const view of asked) await makeView(run, view);
    if (body) await uploadBody(run, body);
    const views = body && !asked.includes('body') ? [...asked, 'body' as const] : asked;

    await fill(run, l.name, 'Character name box', character.name);
    if (character.personality) await fill(run, l.personality, 'Character personality box', character.personality);
    if (character.voice) await chooseVoice(run, character.voice, character.voice_style, character.name);
    run.guard();
    press(page.one(CONTROL_SELECTOR, l.done, 'Done button'));
    // Saved: Flow left the page, or the page still holds the name (a lost name would make the
    // character unpickable by it).
    const nameKept = () => {
      const box = findAll(page.doc, TEXTBOX_SELECTOR, l.name)[0];
      return box !== undefined && boxText(box) === character.name.replace(/\s+/g, ' ').trim();
    };
    await run.sleep(2000);
    const saved = await page.waitFor(() => page.onCharacterPage() !== id || nameKept(), PAGE_MS, 500);
    if (!saved) throw new FlowUiError(`After Done the character does not carry the name "${character.name}"; visible: ${run.visible()}`);
    run.guard();
    host.send({ type: 'job.character_saved', job_id: spec.job_id, flow_character_id: id, name: character.name, voice: character.voice, views });
    await page.backToGrid(spec.flow_project_url).catch(() => undefined);
  } catch (error) {
    const failure = failureFor(error, run.phase);
    if (!failure) return;
    if (run.phase !== 'after_submit' || character?.discard_id) {
      run.fail(failure.code, failure.message);
      return;
    }
    // After the pick Flow holds a draft character: move it to Flow's trash so it cannot be
    // mistaken for the real one, or say where it is when that fails too.
    const where = page.onCharacterPage();
    const trashed = where ? await trashOpenCharacter(run).catch(() => false) : false;
    const hint = trashed
      ? ` The draft character (${where}) was moved to Flow's trash; queue it again.`
      : ` The character was started in Flow${where ? ` (${where})` : ''}; finish or remove it there before queueing it again.`;
    if (trashed) await page.backToGrid(spec.flow_project_url).catch(() => undefined);
    run.fail('NOT_ACCEPTED', `${failure.message}${hint}`);
  }
}
