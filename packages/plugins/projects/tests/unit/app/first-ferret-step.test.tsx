/**
 * The setup flow's last step, "Your first ferret" (O7): the prompt box with one chip pressed and the first job prefilled, a
 * choose-one list of the scan's folders (the top one chosen, a new empty project when none), a tool dropdown only when more than
 * one is ready, and ONE primary (the footer's "Start ferret") that makes the project, starts the ferret in auto mode once, and
 * moves the flow on. A refusal says one sentence and stays.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil, WithSlotPanels } from '@ferretry/app/testing';
import { MESSAGE_BOX_SLOT, type MessageBoxSlotProps } from '@ferretry/core-ferrets/contract';
import { type ReactElement, type ReactNode, useEffect, useRef } from 'react';
import {
  RuntimeCatalogSchema,
  RuntimeLabelSchema,
  SetupScanSchema,
  WITH_NAMES,
} from '@ferretry/plugin-runtimes/contract';
import { FirstFerretStep } from '../../../app/views/first-ferret-step.tsx';
import { attemptKey } from '../../../app/views/first-ferret-model.ts';
import { ANSWERED, type Call, clickEvent, emit, PROJECT, refusal, scripted } from './support/client.ts';
import { stepRecorder } from './support/step-recorder.ts';

const SCAN = 'GET /v1/runtimes/setup/scan';
const RUNTIMES = 'GET /v1/runtimes';
const LIST = 'GET /v1/projects';
const FOLDERS = 'GET /v1/projects/folders';
const REGISTER = 'POST /v1/projects';
const START = 'POST /v1/ferrets';

const scan = (paths: readonly string[]) =>
  SetupScanSchema.parse({
    machine: 'studio',
    format: 'present',
    tools: [],
    harnesses: [
      {
        harness: 'claude-code',
        installed: true,
        account: { state: 'signed-in' },
        mcpServers: [],
        skills: [],
        secretKeys: [],
        missingCommands: [],
        problems: [],
        projectInstructions: paths.map(path => ({ path, file: 'CLAUDE.md', verified: true })),
      },
    ],
    runtimes: [],
    updates: [],
    duplicates: [],
    notes: [],
    importing: { available: true },
  });

const runtime = (wrapper: string, harness: 'claude-code' | 'codex', launchable = true) => ({
  id: `rt-${wrapper}`,
  name: wrapper,
  wrapper,
  harness,
  credential: { id: `login-${wrapper}`, store: 'host', status: 'ready' },
  profile: 'Default',
  stack: { harness, available: { available: true }, applied: [], skipped: [], conflicts: [], partial: [] },
  modelSet: { source: 'harness-default' },
  launch: launchable ? { available: true } : { available: false, reason: 'Sign in to launch' },
  sameAs: [],
});
const catalog = (...rows: ReturnType<typeof runtime>[]) =>
  RuntimeCatalogSchema.parse({ format: 'present', runtimes: rows });

const CLAUDE = runtime('claude-default', 'claude-code');
const CODEX = runtime('codex-default', 'codex');

const home = { path: '/home/k', crumbs: [{ name: '~', path: '/home/k' }], entries: [], truncated: false };

const open = async (
  routes: Record<string, unknown>,
  calls: Call[] = [],
  wrap: (node: ReactElement) => ReactElement = node => node,
) => {
  const recorder = stepRecorder('client');
  const client = scripted(
    {
      [SCAN]: scan(['/work/atlas', '/work/notes']),
      [RUNTIMES]: catalog(CLAUDE),
      [LIST]: [],
      [FOLDERS]: home,
      [REGISTER]: ANSWERED,
      [START]: { id: 'ferret-1' },
      ...routes,
    },
    calls,
  );
  const mounted = await mount(wrap(<FirstFerretStep step={recorder.host} client={client} daemon="workstation" />));
  await settleUntil(() => recorder.calls.includes('ready'), 'the page is ready', interact);
  return { recorder, mounted, calls };
};

const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const start = async (recorder: ReturnType<typeof stepRecorder>) => {
  const act = must(recorder.act, 'the footer act');
  await interact(() => act.onClick());
};
const settled = (recorder: ReturnType<typeof stepRecorder>, what: string) =>
  settleUntil(() => recorder.calls.includes('next') || recorder.act?.busy !== true, what, interact);
const prompt = (mounted: Mounted) =>
  must(mounted.container.querySelector<HTMLTextAreaElement>('[data-first-ferret-prompt]'), 'the prompt box');
const chosenRow = (mounted: Mounted): string | undefined =>
  mounted.container.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.closest('label')?.textContent ??
  undefined;

// The DOM (and its storage) exists once a page is mounted; before the first mount there is nothing to clear.
const forget = (): void => globalThis.localStorage?.clear();
beforeEach(forget);
afterEach(forget);

describe('the First ferret step follows a tool that becomes ready while it is open', () => {
  it('offers the second tool once the machine says its runtimes moved, keeping the prompt and the quiet reads (red before: read once)', async () => {
    const calls: Call[] = [];
    let ready = catalog(CLAUDE);
    const recorder = stepRecorder('client');
    const client = scripted(
      {
        [SCAN]: scan(['/work/atlas']),
        [RUNTIMES]: () => ready,
        [LIST]: [],
        [FOLDERS]: home,
      },
      calls,
    );
    const mounted = await mount(<FirstFerretStep step={recorder.host} client={client} daemon="workstation" />);
    await settleUntil(() => recorder.calls.includes('ready'), 'the page is ready', interact);
    expect(mounted.container.querySelector('[data-first-ferret-runtime]')).toBeNull();
    // Something is typed: it must stay.
    const box = prompt(mounted);
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, 'my own first job');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    ready = catalog(CLAUDE, CODEX);
    const before = calls.filter(call => call.route === RUNTIMES).length;
    await interact(async () => emit(client, { runtimes: ['codex-default'], profiles: [], modelSets: [] }));
    await settleUntil(
      () => mounted.container.querySelector('[data-first-ferret-runtime]') !== null,
      'the tool dropdown, now that two tools are ready',
      interact,
    );
    const again = calls.filter(call => call.route === RUNTIMES);
    expect(again.length).toBeGreaterThan(before);
    // The background read is quiet, and the scan (the folders) is not read again.
    expect(again.at(-1)?.quiet).toBe(true);
    expect(calls.filter(call => call.route === SCAN)).toHaveLength(1);
    expect(prompt(mounted).value).toBe('my own first job');
    await mounted.unmount();
  });
});

describe('the First ferret step: an event during the first read', () => {
  const held = (later: () => unknown) => {
    let release: () => void = () => undefined;
    const open = new Promise<void>(resolve => (release = resolve));
    let asked = 0;
    return {
      route: async () => {
        asked += 1;
        if (asked === 1) {
          await open;
          return catalog(CLAUDE);
        }
        return later();
      },
      asked: () => asked,
      release: () =>
        interact(async () => {
          release();
          await new Promise(resolve => setTimeout(resolve, 10));
        }),
    };
  };
  const mountHeld = async (later: () => unknown) => {
    const recorder = stepRecorder('client');
    const run = held(later);
    const client = scripted({ [SCAN]: scan(['/work/atlas']), [RUNTIMES]: run.route, [LIST]: [], [FOLDERS]: home });
    const mounted = await mount(<FirstFerretStep step={recorder.host} client={client} daemon="workstation" />);
    await settleUntil(() => run.asked() === 1, 'the first read is asked', interact);
    return { recorder, run, client, mounted };
  };

  it('the event answers FIRST: the first read lands with ITS list (two tools), not the older one (red before: the event answer was dropped)', async () => {
    const { recorder, run, client, mounted } = await mountHeld(() => catalog(CLAUDE, CODEX));
    await interact(async () => emit(client, { runtimes: ['codex-default'], profiles: [], modelSets: [] }));
    await settleUntil(() => run.asked() === 2, 'the event read is asked', interact);
    await run.release();
    await settleUntil(() => recorder.calls.includes('ready'), 'the page is ready', interact);
    expect(
      mounted.container.querySelector('[data-first-ferret-runtime]'),
      'two tools are ready: the dropdown',
    ).not.toBeNull();
    // The folders the first read found are kept.
    expect(mounted.container.textContent).toContain('atlas');
    await mounted.unmount();
  });

  it('the event read FAILS while the first is on its way: the first answer is drawn', async () => {
    const { recorder, run, client, mounted } = await mountHeld(() => refusal(502, 'relay dropped'));
    await interact(async () => emit(client, { runtimes: ['codex-default'], profiles: [], modelSets: [] }));
    await settleUntil(() => run.asked() === 2, 'the event read is asked', interact);
    await run.release();
    await settleUntil(() => recorder.calls.includes('ready'), 'the page is ready', interact);
    expect(mounted.container.querySelector('[data-first-ferret-failed]')).toBeNull();
    expect(mounted.container.textContent).toContain('atlas');
    await mounted.unmount();
  });
});

describe('the First ferret step that already says it FAILED hears the tools come back', () => {
  const gate = () => {
    let open: () => void = () => undefined;
    const promise = new Promise<void>(resolve => (open = resolve));
    return { promise, open };
  };
  const failed = (mounted: Mounted) => mounted.container.querySelector('[data-first-ferret-failed]');
  const dropdown = (mounted: Mounted) => mounted.container.querySelector('[data-first-ferret-runtime]');
  const turns = () => interact(async () => new Promise(resolve => setTimeout(resolve, 10)));

  it('(a) the first read failed, then the machine says its runtimes moved: tools and folders are drawn, no press (red before: the failure stayed)', async () => {
    const calls: Call[] = [];
    let asked = 0;
    const recorder = stepRecorder('client');
    const client = scripted(
      {
        [SCAN]: scan(['/work/atlas']),
        [RUNTIMES]: () => {
          asked += 1;
          return asked === 1 ? refusal(502, 'relay dropped') : catalog(CLAUDE, CODEX);
        },
        [LIST]: [],
        [FOLDERS]: home,
      },
      calls,
    );
    const mounted = await mount(<FirstFerretStep step={recorder.host} client={client} daemon="workstation" />);
    await settleUntil(() => failed(mounted) !== null, 'the page says it failed', interact);
    expect(dropdown(mounted)).toBeNull();
    await interact(async () => emit(client, { runtimes: ['codex-default'], profiles: [], modelSets: [] }));
    await settleUntil(() => dropdown(mounted) !== null, 'the tools, without a press of Try again', interact);
    expect(failed(mounted)).toBeNull();
    // Folders and tools were both read anew, as Try again does.
    expect(calls.filter(call => call.route === SCAN).length).toBeGreaterThanOrEqual(2);
    expect(mounted.container.textContent).toContain('atlas');
    await mounted.unmount();
  });

  it('(b) the first read FAILS while the event read is on its way, which then lands well: the same (red before: the failure stayed)', async () => {
    const first = gate();
    const event = gate();
    let asked = 0;
    const recorder = stepRecorder('client');
    const client = scripted({
      [SCAN]: scan(['/work/atlas']),
      [RUNTIMES]: async () => {
        asked += 1;
        if (asked === 1) {
          await first.promise;
          return refusal(502, 'relay dropped');
        }
        if (asked === 2) await event.promise;
        return catalog(CLAUDE, CODEX);
      },
      [LIST]: [],
      [FOLDERS]: home,
    });
    const mounted = await mount(<FirstFerretStep step={recorder.host} client={client} daemon="workstation" />);
    await settleUntil(() => asked === 1, 'the first read is asked', interact);
    await interact(async () => emit(client, { runtimes: ['codex-default'], profiles: [], modelSets: [] }));
    await settleUntil(() => asked === 2, 'the event read is asked', interact);
    first.open();
    await settleUntil(() => failed(mounted) !== null, 'the first read failed: the page says so', interact);
    event.open();
    await turns();
    await settleUntil(() => dropdown(mounted) !== null, 'the tools, without a press of Try again', interact);
    expect(failed(mounted)).toBeNull();
    await mounted.unmount();
  });

  it('an event read that FAILS changes nothing on a failed page: no read loop, the sentence stays', async () => {
    let asked = 0;
    const recorder = stepRecorder('client');
    const client = scripted({
      [SCAN]: scan(['/work/atlas']),
      [RUNTIMES]: () => {
        asked += 1;
        return refusal(502, 'relay dropped');
      },
      [LIST]: [],
      [FOLDERS]: home,
    });
    const mounted = await mount(<FirstFerretStep step={recorder.host} client={client} daemon="workstation" />);
    await settleUntil(() => failed(mounted) !== null, 'the page says it failed', interact);
    await interact(async () => emit(client, { runtimes: ['codex-default'], profiles: [], modelSets: [] }));
    await turns();
    const readsAfterEvent = asked;
    await turns();
    expect(asked, 'no further reads without a press').toBe(readsAfterEvent);
    expect(failed(mounted)).not.toBeNull();
    await mounted.unmount();
  });
});

describe('the First ferret step names runtimes as Settings does', () => {
  it('asks for the names the owner gave: a runtime renamed "Work" is "Work", the other on its login "Claude"', async () => {
    // The daemon as the real one answers: no names asked, no label in the answer.
    const one = { id: 'login-one', store: 'host', status: 'ready' };
    const rows = [
      { ...runtime('claude-a', 'claude-code'), credential: one, label: RuntimeLabelSchema.parse('Work') },
      { ...runtime('claude-b', 'claude-code'), credential: one },
    ];
    const { mounted } = await open({
      [RUNTIMES]: (call: Call) =>
        RuntimeCatalogSchema.parse({
          format: 'present',
          runtimes: rows.map(row => (call.query?.names === WITH_NAMES.names ? row : { ...row, label: undefined })),
        }),
    });
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('Work');
    expect(text).not.toContain('claude-a');
  });
});

describe('the First ferret step', () => {
  it('draws the prompt first, prefilled with the first job and its chip pressed', async () => {
    const { mounted } = await open({});
    const body = must(mounted.container.querySelector('[data-onboarding-step-body="first-ferret"]'), 'the body');
    expect(body.firstElementChild?.getAttribute('data-first-ferret-job')).toBe('');
    expect(prompt(mounted).value).toBe('Explain what this project does, in five bullets.');
    const chips = [...mounted.container.querySelectorAll('[data-first-ferret-chip]')];
    expect(chips).toHaveLength(4);
    expect(chips.filter(chip => chip.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
    expect(chips[0]?.getAttribute('aria-pressed')).toBe('true');
  });

  it('chooses the top scan folder, then a new empty project as the last row', async () => {
    const { mounted } = await open({});
    expect(chosenRow(mounted)).toContain('/work/atlas');
    const rows = [...mounted.container.querySelectorAll('input[type="radio"]')];
    expect(rows).toHaveLength(3);
    expect(rows.at(-1)?.closest('label')?.textContent).toContain('A new empty project');
  });

  it('with nothing found, a new empty project is the one row and it is chosen', async () => {
    const { mounted } = await open({ [SCAN]: scan([]) });
    expect(mounted.container.querySelectorAll('input[type="radio"]')).toHaveLength(1);
    expect(chosenRow(mounted)).toContain('A new empty project');
  });

  it('with a scan that cannot be read, still offers the new empty project', async () => {
    const { mounted } = await open({ [SCAN]: refusal(403, 'confirm first') });
    expect(chosenRow(mounted)).toContain('A new empty project');
  });

  it('suggests at most three folders', async () => {
    const { mounted } = await open({ [SCAN]: scan(['/a', '/b', '/c', '/d', '/e']) });
    expect(mounted.container.querySelectorAll('input[type="radio"]')).toHaveLength(4);
  });

  it('hides the tool dropdown with one ready tool and shows it, with each name and its status, with two', async () => {
    const one = await open({});
    expect(one.mounted.container.querySelector('[data-first-ferret-runtime]')).toBeNull();
    const two = await open({ [RUNTIMES]: catalog(CLAUDE, CODEX, runtime('codex-off', 'codex', false)) });
    const dropdown = must(two.mounted.container.querySelector('[data-first-ferret-runtime]'), 'the tool dropdown');
    // ONE control (not a strip of pills): it shows the chosen tool, and a plain sentence says it is ready.
    expect(dropdown.querySelectorAll('[role="radio"]')).toHaveLength(0);
    expect(dropdown.querySelector('[role="combobox"]')?.textContent).toBe('Claude');
    expect(dropdown.querySelector('[data-first-ferret-runtime-status]')?.textContent).toBe('Claude is ready to start.');
    await press(must(dropdown.querySelector('[role="combobox"]'), 'the dropdown button'));
    const names = [
      ...document.querySelectorAll('[data-select-popover] [role="option"], [role="dialog"] [role="option"]'),
    ];
    expect(names.map(node => node.textContent)).toEqual([
      expect.stringContaining('Claude'),
      expect.stringContaining('Codex'),
    ]);
  });

  it('puts the ready-made jobs on ONE row that scrolls sideways, never wrapping to a second', async () => {
    const { mounted } = await open({});
    const row = must(mounted.container.querySelector('[data-first-ferret-chips]'), 'the chip row');
    expect(row.className).toContain('flex-nowrap');
    expect(row.className).toContain('overflow-x-auto');
    expect(row.className).not.toContain('flex-wrap ');
    expect(row.querySelectorAll('[data-first-ferret-chip]')).toHaveLength(4);
  });

  it('says so, and offers Try again, when the machine cannot say which tools are ready', async () => {
    let answers = 0;
    const { recorder, mounted } = await open({
      [RUNTIMES]: () => {
        answers += 1;
        if (answers === 1) throw new Error('This machine did not answer.');
        return catalog(CLAUDE);
      },
    });
    const failed = must(mounted.container.querySelector('[data-first-ferret-failed]'), 'the failure line');
    expect(failed.textContent).toContain('Could not check which AI tools are ready.');
    expect(mounted.container.querySelector('[data-first-ferret-refused]'), 'not a false "no tool ready"').toBeNull();
    await press(must(failed.querySelector('button'), 'Try again'));
    await settleUntil(
      () => mounted.container.querySelector('[data-first-ferret-prompt]') !== null,
      'the page',
      interact,
    );
    expect(recorder.act?.label).toBe('Start ferret');
    expect(answers).toBe(2);
  });

  it('registers one project and starts one ferret in auto mode, then moves the flow on to its conversation', async () => {
    const { recorder, calls } = await open({});
    expect(recorder.act?.label).toBe('Start ferret');
    await start(recorder);
    await settled(recorder, 'the start');
    expect(calls.filter(call => call.route === REGISTER).map(call => call.body)).toEqual([
      { kind: 'existing-folder', path: '/work/atlas' },
    ]);
    const starts = calls.filter(call => call.route === START);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.body).toEqual({
      runtime: 'claude-default',
      folder: ANSWERED.path,
      mode: 'auto',
      prompt: 'Explain what this project does, in five bullets.',
    });
    expect(starts[0]?.headers?.['x-fy-request-id']).toMatch(/\S+/u);
    expect(recorder.calls).toContain('next');
    expect(recorder.segment.openHref).toBe('/d/workstation/ferrets/ferret-1/chat');
    expect(recorder.segment.firstFerretId).toBe('ferret-1');
    // The next page may offer to link a git account to a project this press made.
    expect(recorder.segment.linkProjectId).toBe(ANSWERED.id);
  });

  it('a chosen folder inside a project starts the ferret there, in that project, and makes no new project (B5-19 S2)', async () => {
    const inside = refusal(422, 'zinc is inside lantern, which is already a project.', 'inside_project');
    Object.assign(inside, { body: { code: 'inside_project', project: { id: PROJECT.id, name: PROJECT.name } } });
    const { recorder, calls } = await open({ [LIST]: [PROJECT], [REGISTER]: inside });
    await start(recorder);
    await settled(recorder, 'the start');
    expect(calls.filter(call => call.route === REGISTER)).toHaveLength(1);
    const starts = calls.filter(call => call.route === START);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.body).toMatchObject({ folder: '/work/atlas' });
    expect(recorder.calls).toContain('next');
    expect(recorder.segment.linkProjectId).toBeUndefined();
  });

  it('makes a new empty project under the home folder when that is chosen', async () => {
    const { recorder, calls } = await open({ [SCAN]: scan([]) });
    await start(recorder);
    await settled(recorder, 'the start');
    expect(calls.filter(call => call.route === REGISTER).map(call => call.body)).toEqual([
      { kind: 'new-folder', path: '/home/k/my-first-ferret-project', initializeGit: true },
    ]);
    expect(calls.filter(call => call.route === START)).toHaveLength(1);
  });

  it('a chip changes what is sent, and typing leaves no chip pressed', async () => {
    const { recorder, mounted, calls } = await open({});
    await press(must(mounted.container.querySelector('[data-first-ferret-chip="bug"]'), 'the Find a bug chip'));
    expect(prompt(mounted).value).toContain('likely bug');
    await start(recorder);
    await settled(recorder, 'the start');
    expect(
      (
        must(
          calls.find(call => call.route === START),
          'the start',
        ).body as { prompt: string }
      ).prompt,
    ).toContain('likely bug');
    const typed = await open({});
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(prompt(typed.mounted), 'Hi');
      prompt(typed.mounted).dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(typed.mounted.container.querySelectorAll('[data-first-ferret-chip][aria-pressed="true"]')).toHaveLength(0);
  });

  it('a press repeated after a reload sends the SAME request id, so the daemon answers the same ferret', async () => {
    const first = await open({ [START]: refusal(502, 'lost') });
    await start(first.recorder);
    await settleUntil(
      () => first.mounted.container.querySelector('[data-first-ferret-refused]') !== null,
      'refused',
      interact,
    );
    const held = first.calls.find(call => call.route === START)?.headers?.['x-fy-request-id'];
    expect(localStorage.getItem(attemptKey('workstation'))).toContain(held ?? 'missing');
    // A reload: a new page, the same browser storage.
    const again = await open({});
    await start(again.recorder);
    await settled(again.recorder, 'the repeat');
    expect(again.calls.find(call => call.route === START)?.headers?.['x-fy-request-id']).toBe(held);
    expect(again.calls.filter(call => call.route === START)).toHaveLength(1);
  });

  it('refuses in one sentence, makes nothing, and stays when no tool is ready', async () => {
    const { recorder, mounted, calls } = await open({
      [RUNTIMES]: catalog(runtime('claude-off', 'claude-code', false)),
    });
    expect(mounted.container.querySelector('[data-first-ferret-refused]')?.textContent).toContain(
      'No AI tool is ready',
    );
    expect(recorder.act?.disabled).toBe(true);
    expect(calls.filter(call => call.route === REGISTER || call.route === START)).toHaveLength(0);
    expect(recorder.calls).not.toContain('next');
  });

  it('a start the daemon refuses shows its sentence, stays on the step, and the press can be repeated', async () => {
    const { recorder, mounted, calls } = await open({ [START]: refusal(422, 'That folder is outside your home.') });
    await start(recorder);
    await settleUntil(
      () => mounted.container.querySelector('[data-first-ferret-refused]') !== null,
      'refused',
      interact,
    );
    expect(mounted.container.querySelector('[data-first-ferret-refused]')?.textContent).toBe(
      'That folder is outside your home.',
    );
    expect(recorder.calls).not.toContain('next');
    expect(recorder.act?.busy).toBe(false);
    expect(calls.filter(call => call.route === START)).toHaveLength(1);
  });

  it('has one primary: the footer act; the body draws no Start button', async () => {
    const { recorder, mounted } = await open({});
    expect(recorder.calls.filter(call => call === 'act')).toHaveLength(1);
    const buttons = [...mounted.container.querySelectorAll('button')].map(node => node.textContent ?? '');
    expect(buttons.some(text => /start ferret/iu.test(text))).toBe(false);
    expect(mounted.container.querySelectorAll('.kt-btn-primary, [data-variant="primary"]')).toHaveLength(0);
  });
});

describe('the First ferret step and the message box slot', () => {
  const holder: { props?: MessageBoxSlotProps } = {};
  const box = (): MessageBoxSlotProps => must(holder.props, 'the box was drawn');
  /** Like the chat's box: it tells its files once it stands. */
  const stub = (props: Record<string, unknown>): ReactNode => {
    const given = props as unknown as MessageBoxSlotProps;
    holder.props = given;
    const told = useRef(given.onFiles);
    useEffect(() => told.current?.([]), []);
    return <section data-stub-box="" />;
  };
  const withBox = (node: ReactElement, view: (props: Record<string, unknown>) => ReactNode = stub): ReactElement => (
    <WithSlotPanels slots={{ [MESSAGE_BOX_SLOT]: [{ plugin: 'conversation', id: 'message-box', view }] }}>
      {node}
    </WithSlotPanels>
  );
  const file = (name: string, content: string) => ({ name, type: 'text/plain', blob: new Blob([content]) });
  beforeEach(() => {
    holder.props = undefined;
  });

  it('draws the shared box in place of its textarea, with the footer as the one Start (no button of its own in the box)', async () => {
    const { mounted } = await open({}, [], withBox);
    expect(mounted.container.querySelector('[data-first-ferret-prompt]')).toBeNull();
    expect(box().words).toContain('');
    expect(box().sendFromHost).toBe(0);
    expect(box().files).toEqual({ max: 16, maxTotalBytes: 20 * 1024 * 1024 });
  });

  it('the footer press goes through the box, and its files travel inline in the start', async () => {
    const calls: Call[] = [];
    const { recorder } = await open({}, calls, withBox);
    await start(recorder);
    expect(box().sendFromHost).toBe(1);
    await interact(async () => await box().onSend([file('a.txt', 'abc')]));
    await settled(recorder, 'the start');
    const body = calls.find(call => call.route === START)?.body as { initialAttachments?: unknown };
    expect(body.initialAttachments).toEqual([{ filename: 'a.txt', mime: 'text/plain', base64: 'YWJj' }]);
    expect(recorder.calls).toContain('next');
  });

  it('a press while the box is still on its way is kept, and goes through the box once it stands', async () => {
    // Its code is not here yet: the slot is there and the box draws nothing.
    const { recorder } = await open({}, [], node =>
      withBox(node, props => {
        holder.props = props as unknown as MessageBoxSlotProps;
        return null;
      }),
    );
    await start(recorder);
    // What a box that comes now sees first is no press; the press follows when it says that it stands.
    expect(box().sendFromHost).toBe(0);
    await interact(() => box().onFiles?.([]));
    expect(box().sendFromHost).toBe(1);
  });

  it('a refused start rejects (the box keeps words and files), the page says it beside the footer Start, and the repeat is the same request', async () => {
    let tries = 0;
    const calls: Call[] = [];
    const { mounted } = await open(
      {
        [START]: () => {
          tries += 1;
          return tries === 1 ? refusal(502, 'The tool is busy') : { id: 'ferret-1' };
        },
      },
      calls,
      withBox,
    );
    let failure: unknown;
    await interact(async () => {
      failure = await box()
        .onSend([file('a.txt', 'abc')])
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
    });
    expect(failure).toBeInstanceOf(Error);
    expect(mounted.container.querySelector('[data-first-ferret-refused]')?.textContent).toContain('The tool is busy');
    await interact(async () => await box().onSend([file('a.txt', 'abc')]));
    const ids = calls.filter(call => call.route === START).map(call => call.headers?.['x-fy-request-id']);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  });

  it('keeps a start with files as its digest, never the body; after a reload the footer waits until the files are added again', async () => {
    const first = await open({ [START]: () => new Promise(() => undefined) }, [], withBox);
    void box().onSend([file('big.bin', 'x'.repeat(2000))]);
    await interact(async () => await new Promise(done => setTimeout(done, 20)));
    const kept = localStorage.getItem(attemptKey('workstation')) ?? '';
    expect(kept).toMatch(/[0-9a-f]{64}/u);
    expect(kept).not.toContain('initialAttachments');
    expect(kept).not.toContain('eHh4eHh4');
    await first.mounted.unmount();
    holder.props = undefined;
    // Reloaded: the daemon knows nothing of that request, so the files must be added again.
    const again = await open({ 'GET /v1/ferrets/by-request/:requestId': refusal(404, 'none') }, [], withBox);
    await settleUntil(() => again.recorder.act?.disabled === true, 'the footer waits', interact);
    expect(box().blocked).toContain('Add the files again');
    await interact(() => box().onFiles?.([{ name: 'big.bin', size: 2000 }]));
    await settleUntil(() => again.recorder.act?.disabled === false, 'the footer is ready', interact);
  });

  it('after a start with a file was answered, the next visit finds nothing cut off: it stays, with no sentence about lost files', async () => {
    const first = await open({}, [], withBox);
    await interact(async () => await box().onSend([file('a.txt', 'abc')]));
    expect(localStorage.getItem(attemptKey('workstation'))).toBeNull();
    await first.mounted.unmount();
    holder.props = undefined;
    const again = await open(
      { 'GET /v1/ferrets/by-request/:requestId': { id: 'ferret-1', state: 'running' } },
      [],
      withBox,
    );
    expect(again.recorder.calls).not.toContain('next');
    expect(again.mounted.container.querySelector('[data-first-ferret-lost-files]')).toBeNull();
    expect(box().blocked ?? '').not.toContain('files are gone');
  });

  it('NEW words with a known first ferret go nowhere: no start, the words stay, and the link to that ferret stands', async () => {
    const first = await open({ [START]: () => new Promise(() => undefined) }, [], withBox);
    void box().onSend([file('big.bin', 'x'.repeat(2000))]);
    await interact(async () => await new Promise(done => setTimeout(done, 20)));
    await first.mounted.unmount();
    holder.props = undefined;
    const calls: Call[] = [];
    const again = await open(
      { 'GET /v1/ferrets/by-request/:requestId': { id: 'ferret-9', state: 'starting' } },
      calls,
      withBox,
    );
    await interact(() => box().onFiles?.([{ name: 'other.bin', size: 5 }]));
    let failure: unknown;
    await interact(async () => {
      failure = await box()
        .onSend([file('other.bin', 'other')])
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
    });
    expect(failure).toBeInstanceOf(Error);
    expect(calls.filter(call => call.route === START)).toHaveLength(0);
    expect(again.recorder.calls).not.toContain('next');
    expect(again.mounted.container.querySelector('[data-first-ferret-went-through]')).not.toBeNull();
  });

  it('a reload that finds the ferret already started goes on to it', async () => {
    const first = await open({ [START]: () => new Promise(() => undefined) }, [], withBox);
    void box().onSend([file('big.bin', 'x'.repeat(2000))]);
    await interact(async () => await new Promise(done => setTimeout(done, 20)));
    await first.mounted.unmount();
    holder.props = undefined;
    const again = await open(
      { 'GET /v1/ferrets/by-request/:requestId': { id: 'ferret-9', state: 'running' } },
      [],
      withBox,
    );
    await settleUntil(() => again.recorder.calls.includes('next'), 'goes on to the ferret', interact);
  });
});
