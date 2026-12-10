import type { ClickJobSpec, FlowVoiceInfo } from '@scenewright/shared';
import { VOICE_PREVIEW_BASE64_MAX } from '@scenewright/shared';
import { CONTROL_SELECTOR, TEXTBOX_SELECTOR, findAll, isVisible, nameOf, press, typeInto } from '../flow/dom.js';
import { FlowUiError, type FlowPage } from '../flow/flow-page.js';
import { readFlowBlob } from './blob-reader.js';
import { ensureProjectGrid, failureFor, guard, type DriverHost } from './driver-host.js';

/** How long Flow takes to speak a line (a 3.6 s line took about 10 s, seen 10/12). */
const PREVIEW_TIMEOUT_MS = 60_000;
/** The Voices list renders about 15 options at a time (seen 10/12): it is read while scrolling. */
const SCROLL_STEP_PX = 150;
const MAX_SCROLLS = 200;

/** The option whose pane is shown (seen 10/12: class "asset-item asset-item-active"). */
const ACTIVE_OPTION = 'asset-item-active';

/** A Voices option starts with its icon's name (seen 10/12). */
const VOICE_OPTION = /^voice_selection/;

/** Material icon names Flow puts in option text ("voice_selection"); a voice may be named in lower case ("kore"). */
const ICON_WORD = /^[a-z0-9]+(_[a-z0-9]+)+$/;

/** Name and description of a Voices option: "voice_selection Achernar Female, soft, high pitch". */
export function readVoiceOption(option: HTMLElement): FlowVoiceInfo | null {
  const leaves = [...option.querySelectorAll('*')]
    .filter((el) => el.children.length === 0)
    .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
    .filter((text) => text !== '' && !ICON_WORD.test(text));
  if (leaves.length >= 1) {
    const [name, ...rest] = leaves;
    return { name: name!.slice(0, 60), description: rest.join(', ').slice(0, 200) };
  }
  const match = /^(?:voice_selection )?(\S+)\s*(.*)$/.exec(nameOf(option));
  return match ? { name: match[1]!.slice(0, 60), description: match[2]!.slice(0, 200) } : null;
}

function scrollerOf(el: HTMLElement | undefined): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 2) return node;
  }
  return null;
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * The `voice` job: open the composer's picker on its Voices tab, read every
 * voice and, when asked, have Flow speak a line in one of them (Sample
 * dialogue, Customize performance, Play preview) and send the audio Flow
 * played. Nothing is saved in Flow, so no submit intent is needed.
 */
export async function runVoiceJob(page: FlowPage, host: DriverHost, spec: ClickJobSpec): Promise<void> {
  const ids = { job_id: spec.job_id, batch_id: null };
  const sleep = (ms: number) => host.clock.sleep(ms);
  const preview = spec.voice?.preview ?? null;
  let sample: HTMLElement | null = null;
  let performance: HTMLElement | null = null;
  let search: HTMLElement | null = null;
  try {
    await ensureProjectGrid(page, spec.flow_project_url);
    guard(page, host, ids);
    await page.setAgentPanel(false);
    const picker = (await page.openComposerPicker()) ?? page.doc;
    const tab = findAll(picker, '[role="tab"]', page.labels.pickerVoicesTab)[0] ?? findAll(picker, CONTROL_SELECTOR, page.labels.pickerVoicesTab)[0];
    if (!tab) throw new FlowUiError(`The picker has no Voices tab; visible: ${page.visibleNames().slice(0, 40).join(', ')}`);
    press(tab);
    if (tab.hasAttribute('aria-selected') && !(await page.waitFor(() => tab.getAttribute('aria-selected') === 'true', 3000))) {
      throw new FlowUiError("The picker's Voices tab did not open");
    }
    // Only voice options carry the voice icon: what the previous tab listed is never read as a voice.
    const options = () => findAll(picker, '[role="option"]', VOICE_OPTION);
    if (!(await page.waitFor(() => options().length > 0, 5000))) throw new FlowUiError('The Voices tab listed no voices');
    await sleep(500);

    const voices = new Map<string, FlowVoiceInfo>();
    const readVisible = () => {
      for (const option of options()) {
        const voice = readVoiceOption(option);
        if (voice && !voices.has(voice.name)) voices.set(voice.name, voice);
      }
    };
    const scroller = scrollerOf(options()[0]);
    readVisible();
    if (scroller) {
      for (let i = 0; i < MAX_SCROLLS; i += 1) {
        const top = scroller.scrollTop;
        scroller.scrollTop = top + SCROLL_STEP_PX;
        await sleep(200);
        readVisible();
        if (scroller.scrollTop === top) break;
      }
      scroller.scrollTop = 0;
      await sleep(200);
    }
    guard(page, host, ids);
    if (voices.size === 0) throw new FlowUiError('No voice could be read from the Voices tab');

    let audio: { mime: string; audio_base64: string } | null = null;
    if (preview) {
      if (!voices.has(preview.name)) throw new FlowUiError(`Flow lists no voice "${preview.name}"`);
      // Pressing an option adds the voice to the prompt and closes the picker (seen 10/12): the pane
      // shows the active option instead, which searching for the name makes the voice.
      const active = () => options().find((option) => option.classList.contains(ACTIVE_OPTION)) ?? null;
      const isChosen = () => readVoiceOption(active() ?? page.doc.createElement('i'))?.name === preview.name;
      search = findAll(picker, TEXTBOX_SELECTOR, page.labels.assetSearch)[0] ?? null;
      if (!search) throw new FlowUiError('The picker shows no search box');
      typeInto(search, preview.name);
      await page.waitFor(() => options().some((option) => readVoiceOption(option)?.name === preview.name), 5000);
      // A longer name that holds this one may be listed first: step down to the voice.
      for (let step = 0; step < 10 && !isChosen(); step += 1) {
        search.focus();
        search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true }));
        await sleep(300);
      }
      if (!isChosen()) throw new FlowUiError(`Voice "${preview.name}" could not be chosen in the picker`);
      await sleep(500);

      const play = await page.waitFor(() => findAll(page.doc, CONTROL_SELECTOR, page.labels.voicePreviewPlay)[0], 5000);
      if (!play) throw new FlowUiError(`The voice pane shows no Play preview button; visible: ${page.visibleNames().slice(0, 40).join(', ')}`);
      const pane = play.closest('flow-add-menu-detail-pane') ?? play.parentElement?.parentElement?.parentElement ?? page.doc;
      const boxes = [...pane.querySelectorAll<HTMLElement>('textarea')].filter(isVisible);
      performance = boxes.find((box) => page.labels.character.voicePerformance.test(nameOf(box))) ?? null;
      sample = boxes.find((box) => box !== performance) ?? null;
      if (!sample) throw new FlowUiError('The voice pane shows no Sample dialogue box');
      typeInto(sample, preview.text);
      if (preview.style) {
        if (!performance) throw new FlowUiError('The voice pane shows no Customize performance box');
        typeInto(performance, preview.style);
      }
      await sleep(300);

      // The pane plays through its own <audio>; muted so a preview makes no sound in the user's browser.
      const player = (): HTMLAudioElement | null => pane.querySelector('audio') ?? page.doc.querySelector<HTMLAudioElement>('flow-voice-preview-pane audio');
      const before = player()?.currentSrc || player()?.src || null;
      const current = player();
      if (current) current.muted = true;
      press(play);
      const src = await page.waitFor(() => {
        const el = player();
        if (!el) return null;
        el.muted = true;
        const now = el.currentSrc || el.src;
        // A typed line plays as a blob; the stock sample (gstatic) would mean Flow ignored the line.
        return now && now !== before && now.startsWith('blob:') ? now : null;
      }, PREVIEW_TIMEOUT_MS, 500);
      guard(page, host, ids);
      if (!src) throw new FlowUiError(`Flow played no preview of "${preview.name}" within ${PREVIEW_TIMEOUT_MS / 1000}s`);
      player()?.pause();
      let blob: Blob;
      try {
        blob = await readFlowBlob(src);
      } catch (error) {
        throw new FlowUiError(`The preview audio could not be read: ${error instanceof Error ? error.message : String(error)}`);
      }
      const audioBase64 = toBase64(await blob.arrayBuffer());
      if (audioBase64.length > VOICE_PREVIEW_BASE64_MAX) throw new FlowUiError(`The preview is too long to send (${blob.size} bytes); use a shorter line`);
      audio = { mime: blob.type || 'audio/wav', audio_base64: audioBase64 };
    }
    host.send({ type: 'job.voice_result', job_id: spec.job_id, voices: [...voices.values()], preview: audio });
  } catch (error) {
    const failure = failureFor(error, 'prepare');
    if (failure) host.send({ type: 'job.failed', job_id: spec.job_id, code: failure.code, message: failure.message, failure_text: null });
  } finally {
    // Leave the composer as a click job expects it: picker closed, nothing typed in the voice pane.
    try {
      if (sample?.isConnected) typeInto(sample, '');
      if (performance?.isConnected) typeInto(performance, '');
      if (search?.isConnected) typeInto(search, '');
      await page.closePicker();
    } catch {
      // The next job opens what it needs itself.
    }
  }
}
