import type { ClickJobSpec } from '@scenewright/shared';
import { CONTROL_SELECTOR, TEXTBOX_SELECTOR, boxText, findAll, press, typeInto } from '../flow/dom.js';
import { FlowUiError, type FlowPage } from '../flow/flow-page.js';
import { failureFor, guard, type DriverHost } from './driver-host.js';

const PAGE_MS = 20_000;

function visible(page: FlowPage): string {
  return page
    .visibleNames()
    .slice(0, 60)
    .map((name) => JSON.stringify(name.slice(0, 60)))
    .join(', ');
}

/**
 * The `flow_project` job: from Flow's home page press "New project", wait for
 * the new project's page (from a project page it goes home first), give it the job's title and report its id, which
 * the server links to the Scenewright project. Pressing "New project" makes
 * the project at once, so the server records the intent first and nothing
 * here is ever retried.
 */
export async function runFlowProjectJob(page: FlowPage, host: DriverHost, spec: ClickJobSpec): Promise<void> {
  const ids = { job_id: spec.job_id, batch_id: null };
  let phase: 'prepare' | 'after_submit' = 'prepare';
  let made: string | null = null;
  const l = page.labels.flowProject;
  try {
    const title = spec.flow_project?.title;
    if (!title) throw new FlowUiError('Flow project job without a title');
    guard(page, host, ids);
    const current = () => l.page.exec(page.doc.location?.pathname ?? '')?.[1] ?? null;
    const newProject = () => findAll(page.doc, CONTROL_SELECTOR, l.newProject)[0] ?? null;
    // A project page can show "New project" too, but pressed there Flow made a project
    // and left the tab on its home page without opening it (10/12): press it only on
    // the home page, going there first from a project page.
    if (current() !== null) {
      const home = findAll(page.doc, CONTROL_SELECTOR, l.home)[0];
      if (!home) throw new FlowUiError(`The project page shows no "Home"; open Flow's home page in the Flow tab. Visible: ${visible(page)}`);
      press(home);
    }
    const start = await page.waitFor(() => (current() === null ? newProject() : null), PAGE_MS, 500);
    if (!start) throw new FlowUiError(`Flow's home page did not show "New project"; now on ${page.href}; visible: ${visible(page)}`);
    guard(page, host, ids);

    const decision = await host.submitIntent({ type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    if (!decision.allowed) return;
    phase = 'after_submit';
    press(start);
    host.send({ type: 'job.submitted', job_id: spec.job_id, accepted: true });

    made = await page.waitFor(() => {
      const id = current();
      return id;
    }, PAGE_MS, 500);
    if (!made) throw new FlowUiError(`Flow did not open a new project after "New project"; now on ${page.href}`);
    // Wait for the project to load its own name (box and tab title agree): a name typed
    // before that is overwritten by Flow's default one ("Dec 04 - 16:35", seen 04/12).
    const titleBox = () => findAll(page.doc, TEXTBOX_SELECTOR, l.title)[0] ?? null;
    const savedName = () => l.documentTitle.exec(page.doc.title)?.[1]?.trim() ?? null;
    const loaded = await page.waitFor(() => {
      const box = titleBox();
      return box !== null && boxText(box) !== '' && savedName() === boxText(box) ? box : null;
    }, PAGE_MS, 500);
    if (!loaded) throw new FlowUiError(`The new project did not show its name; visible: ${visible(page)}`);
    const wanted = title.replace(/\s+/g, ' ').trim();
    let saved = false;
    for (let attempt = 0; attempt < 3 && !saved; attempt += 1) {
      guard(page, host, ids);
      const box = titleBox();
      if (!box) throw new FlowUiError(`The new project shows no title box; visible: ${visible(page)}`);
      typeInto(box, title);
      if (attempt === 0) {
        // Flow saves the name once the box takes Enter or loses focus; the tab title then follows.
        // blur() does nothing in a window without focus, so the events are sent as well (as for character names).
        box.dispatchEvent(new Event('change', { bubbles: true }));
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
        box.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
        box.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        box.blur();
        box.dispatchEvent(new FocusEvent('blur'));
      } else {
        // Flow can ignore those events and keep its default name with the typed one still in the
        // box (seen 10/12): a real Enter in the focused box saves it.
        box.focus();
        const key = await host.realKey('Enter');
        if (!key.ok) throw new FlowUiError(`Enter in the title box failed: ${key.message}`);
      }
      saved = (await page.waitFor(() => savedName() === wanted, 10_000, 500)) === true;
    }
    if (!saved) throw new FlowUiError(`The new project did not take the title "${title}" (Flow shows "${savedName() ?? page.doc.title}")`);
    guard(page, host, ids);
    host.send({ type: 'job.flow_project_created', job_id: spec.job_id, flow_project_id: made, title });
  } catch (error) {
    const failure = failureFor(error, phase);
    if (!failure) return;
    const hint =
      phase !== 'after_submit'
        ? ''
        : made
          ? ` The Flow project ${made} was made; link it with PUT /projects/<id>/flow-project or remove it in Flow.`
          : ' A Flow project may have been made; check Flow\'s home page before queueing again.';
    host.send({ type: 'job.failed', job_id: spec.job_id, code: phase === 'after_submit' ? 'NOT_ACCEPTED' : failure.code, message: `${failure.message}${hint}`, failure_text: null });
  }
}
