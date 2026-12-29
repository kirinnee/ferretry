import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
} from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { ComponentType } from 'react';
import { InstalledPage } from '../../../app/features/onboarding/installed-page.tsx';
import { createSettings } from '../../../app/views/claude-code-settings.tsx';
import { SEVERAL_LINES } from '@ferretry/core-ferrets/contract';
import { noteBlocks } from '../../../app/lib/permission-requests.ts';
import { DialogCard, PermissionCard } from '../../../app/views/prompt-cards.tsx';
import { HarnessCliViewSchema, type HarnessDialog, type PermissionRequest } from '../../../contract/index.ts';
import { type Call, scripted, stepHarness } from '../../fixtures/onboarding/harness.ts';

let clock: ManualClock | undefined;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(() => {
  clock?.restore();
  clock = undefined;
});
const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});
const open: typeof mount = async node => {
  const view = await mount(node);
  mounted.push(view);
  return view;
};
const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};
const button = (root: ParentNode, selector: string): HTMLButtonElement =>
  must(root.querySelector<HTMLButtonElement>(selector), selector);
const named = (root: ParentNode, text: string): HTMLButtonElement =>
  must(
    [...root.querySelectorAll('button')].find(item => item.textContent === text),
    text,
  );
const press = async (target: HTMLButtonElement): Promise<void> => {
  await interact(() => {
    target.click();
    target.click();
  });
  expect(target.disabled).toBe(true);
  expect(target.getAttribute('aria-busy')).toBe('true');
  await interact(() => clock?.advance(175));
  expect(target.querySelector('[data-spinner]') !== null).toBe(true);
};
const REFUSED = 'This machine refused the request.';
const MANUAL = {
  tools: [
    {
      harness: 'claude-code',
      label: 'Claude Code',
      installed: false,
      install: { kind: 'no-package-manager', reason: 'Install it by hand.', manualCommand: 'fake-install' },
    },
  ],
};
const PLAN = {
  tools: [
    {
      harness: 'claude-code',
      label: 'Claude Code',
      installed: false,
      install: { kind: 'runnable', command: 'fake-install' },
    },
  ],
};
const ABSENT = { location: { state: 'absent', searched: ['/fake/bin'] } };
const VIEW = HarnessCliViewSchema.parse({
  harness: 'claude-code',
  location: { state: 'located', path: '/fake/bin/claude', rule: 'PATH', declaredBy: 'PATH' },
  installed: { state: 'ok', version: '2.0.0' },
  method: null,
  plan: { kind: 'self', steps: [{ command: 'fake-update' }], rollback: 'none', pinsVersion: true },
  check: {
    state: 'ok',
    checkedAt: '2026-12-01T12:00:00.000Z',
    latest: { version: '3.0.0', url: 'https://example.invalid/latest' },
  },
  verified: { version: '2.1.0', url: 'https://example.invalid/verified' },
  verification: 'older',
  available: true,
  job: null,
});
const ID = '0123456789abcdef';
const REQUEST: PermissionRequest = {
  id: ID,
  harness: 'claude-code',
  tool: 'Read',
  action: 'read',
  what: '/work/example',
  question: 'Allow?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'No', kind: 'deny' },
  ],
  selected: 1,
};
const DIALOG: HarnessDialog = {
  id: ID,
  harness: 'claude-code',
  kind: 'directory-trust',
  title: 'Trust this folder?',
  options: [
    { number: 1, label: 'Trust', grantsTrust: true },
    { number: 2, label: 'Exit', grantsTrust: false },
  ],
  selected: 2,
  escape: 'cancel',
};

describe('a Claude Code older than the one Ferretry is tested with says so, and never blocks', () => {
  it('names the version there, the version tested and what to press', async () => {
    const client = scripted({ 'GET /v1/claude-code/update': VIEW }, []);
    const Settings = createSettings(client as PluginClient) as ComponentType;
    const view = await open(<Settings />);
    await settle();
    expect(view.container.textContent).toContain(
      'This machine has Claude Code 2.0.0; Ferretry is tested with 2.1.0. Press Update Claude Code below to use it.',
    );
    expect(named(view.container, 'Update Claude Code').disabled).toBe(false);
  });
});

describe('Claude Code actions show the wait (B5-24)', () => {
  for (const fails of [false, true]) {
    const outcome = fails ? 'failure' : 'success';

    it(`installed-page: install sends once and stops on ${outcome}`, async () => {
      const held = Promise.withResolvers<unknown>();
      const calls: Call[] = [];
      const run = stepHarness();
      const client = scripted(
        {
          'GET /v1/claude-code/update': ABSENT,
          'GET /v1/runtimes/setup/scan': PLAN,
          'POST /v1/runtimes/machine/tools/install': () => held.promise,
        },
        calls,
      );
      const view = await open(<InstalledPage client={client} step={run.step} />);
      await settle();
      await press(button(view.container, '[data-install-run]'));
      expect(calls.filter(call => call.route.includes('/install'))).toHaveLength(1);
      await interact(() =>
        fails
          ? held.reject(new Error(REFUSED))
          : held.resolve({
              outcomes: [{ harness: 'claude-code', outcome: 'installed', command: 'fake-install', output: [] }],
            }),
      );
      await settle();
      expect(view.container.querySelector('[data-spinner]') === null).toBe(true);
      expect(run.events.includes('done')).toBe(!fails);
      expect(view.container.textContent).toContain(fails ? REFUSED : 'Claude Code is installed.');
      if (fails) expect(button(view.container, '[data-install-run]').disabled).toBe(false);
    });

    it(`installed-page: check again sends once and stops on ${outcome}`, async () => {
      const held = Promise.withResolvers<unknown>();
      let scans = 0;
      const client = scripted({
        'GET /v1/claude-code/update': ABSENT,
        'GET /v1/runtimes/setup/scan': () => (scans++ === 0 ? MANUAL : held.promise),
      });
      const run = stepHarness();
      const view = await open(<InstalledPage client={client} step={run.step} />);
      await settle();
      await press(named(view.container, 'Check again'));
      expect(scans).toBe(2);
      await interact(() => (fails ? held.reject(new Error(REFUSED)) : held.resolve(MANUAL)));
      await settle();
      expect(view.container.querySelector('[data-spinner]') === null).toBe(true);
      expect(run.events.includes('done')).toBe(false);
      expect(view.container.textContent).toContain(fails ? REFUSED : 'still not on this machine');
    });

    for (const unverified of [false, true]) {
      it(`claude-code-settings: ${unverified ? 'unverified' : 'safe'} update sends once and stops on ${outcome}`, async () => {
        const held = Promise.withResolvers<unknown>();
        const calls: Call[] = [];
        const client = scripted(
          { 'GET /v1/claude-code/update': VIEW, 'POST /v1/claude-code/update': () => held.promise },
          calls,
        );
        const Settings = createSettings(client as PluginClient) as ComponentType;
        const view = await open(<Settings />);
        await settle();
        if (unverified) await interact(() => button(view.container, '[data-unverified-update]').click());
        const target = unverified
          ? button(document, '[data-unverified-confirm]')
          : named(view.container, 'Update Claude Code');
        await press(target);
        expect(calls.filter(call => call.route.startsWith('POST'))).toHaveLength(1);
        if (unverified) expect(button(document, '[data-unverified-cancel]').disabled).toBe(true);
        await interact(() => (fails ? held.reject(new Error(REFUSED)) : held.resolve(VIEW)));
        await settle();
        expect(view.container.querySelector('[data-spinner]') === null).toBe(true);
        if (fails) expect(view.container.textContent).toContain(REFUSED);
        if (!unverified) expect(target.disabled).toBe(false);
        else expect(document.querySelector('[data-unverified-confirm]') === null).toBe(true);
      });
    }

    for (const kind of ['permission', 'choice', 'escape'] as const) {
      it(`prompt-cards: ${kind} spins only the pressed choice and stops on ${outcome}`, async () => {
        const held = Promise.withResolvers<unknown>();
        const calls: Call[] = [];
        const route =
          kind === 'permission' ? 'POST /v1/ferrets/:ferretId/permission' : 'POST /v1/ferrets/:ferretId/dialog';
        const client = scripted({ [route]: () => held.promise }, calls);
        const props = { client, ferret: 'f1', agentName: 'Sam' };
        const view = await open(
          kind === 'permission' ? (
            <PermissionCard {...props} request={REQUEST} />
          ) : (
            <DialogCard {...props} dialog={DIALOG} />
          ),
        );
        const target = button(
          view.container,
          kind === 'permission'
            ? '[data-permission-option="1"]'
            : kind === 'choice'
              ? '[data-dialog-option="1"]'
              : '[data-dialog-escape]',
        );
        await press(target);
        expect(calls).toHaveLength(1);
        expect(view.container.querySelectorAll('[data-spinner]')).toHaveLength(1);
        await interact(() =>
          fails
            ? held.reject(new Error(REFUSED))
            : held.resolve({ [kind === 'permission' ? 'requestId' : 'dialogId']: ID, cleared: true }),
        );
        await settle();
        expect(view.container.querySelector('[data-spinner]') === null).toBe(true);
        expect(target.disabled).toBe(!fails);
        expect(view.container.textContent).toContain(fails ? REFUSED : 'Answered');
      });
    }
  }
});

describe('Claude Code: the update to an unverified version asks first', () => {
  it('opening the dialog and cancelling it write nothing; Confirm writes once and names the version the dialog shows', async () => {
    const calls: Call[] = [];
    const client = scripted({ 'GET /v1/claude-code/update': VIEW, 'POST /v1/claude-code/update': VIEW }, calls);
    const Settings = createSettings(client as PluginClient) as ComponentType;
    const view = await open(<Settings />);
    await settle();
    const writes = (): Call[] => calls.filter(call => call.route.startsWith('POST'));

    await interact(() => button(view.container, '[data-unverified-update]').click());
    expect(document.body.textContent, 'the dialog says what the update does').toContain('could break');
    expect(document.body.textContent, 'and names the version it would install').toContain('3.0.0');
    expect(writes(), 'opening the dialog writes nothing').toHaveLength(0);

    await interact(() => button(document, '[data-unverified-cancel]').click());
    await settle();
    expect(document.querySelector('[data-unverified-confirm]'), 'Cancel closes the dialog').toBeNull();
    expect(writes(), 'Cancel writes nothing').toHaveLength(0);

    await interact(() => button(view.container, '[data-unverified-update]').click());
    await interact(() => button(document, '[data-unverified-confirm]').click());
    await settle();
    expect(writes(), 'Confirm writes exactly once').toHaveLength(1);
    expect(writes()[0]?.init?.body, 'the write confirms and names the version the dialog said').toEqual({
      confirmUnverified: true,
      target: '3.0.0',
    });
  });
});

describe('Claude Code: the permission card says only what was read', () => {
  const OPTIONS: PermissionRequest['options'] = [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'Yes, and don’t ask again for: ls', kind: 'allow-always' },
    {
      number: 3,
      label: 'Yes, and switch to auto mode · auto mode handles these prompts for you',
      kind: 'allow-always',
    },
    { number: 4, label: 'No', kind: 'deny' },
  ];
  const render = async (request: PermissionRequest) =>
    open(<PermissionCard client={scripted({}, [])} ferret="f1" agentName="Sam" request={request} />);

  it('names the two "always" rows apart: Always allow, and Allow and switch to auto mode', async () => {
    const view = await render({ ...REQUEST, action: 'run', tool: 'Bash', what: 'ls', options: OPTIONS });
    const labels = [...view.container.querySelectorAll('button')].map(row => row.firstChild?.textContent);
    expect(labels).toEqual(['Allow once', 'Always allow', 'Allow and switch to auto mode', 'Deny']);
  });

  it('a command not known whole says so, shows the raw lines, and offers only Deny', async () => {
    const view = await render({
      ...REQUEST,
      action: 'run',
      tool: 'Bash',
      what: undefined,
      detail: 'Tip: auto mode handles\n  rm -rf x',
      options: OPTIONS,
    });
    expect(view.container.textContent).toContain('the command could not be read, look at the terminal');
    expect(view.container.querySelector('[data-permission-raw]')?.textContent).toBe(
      'Tip: auto mode handles\n  rm -rf x',
    );
    const kinds = [...view.container.querySelectorAll('button')].map(row => row.getAttribute('data-kind'));
    expect(kinds).toEqual(['deny']);
    expect(view.container.textContent).toContain(
      'The command could not be read whole, so it can only be denied here. To allow it, look at the terminal.',
    );
    expect(view.container.textContent).not.toContain('Allow once');
    expect(view.container.textContent).not.toContain('Always allow');
    expect(view.container.textContent).not.toContain('switch to auto mode');
    // no daemon is known for this client, so no way on is offered; a card for a known machine says where to go
    expect(view.container.querySelector('[data-permission-open-terminal]')).toBeNull();
  });

  it('says the same prompt is still on the screen when the answer was typed and nothing cleared it', async () => {
    const calls: Call[] = [];
    const client = scripted(
      { 'POST /v1/ferrets/:ferretId/permission': () => ({ requestId: ID, cleared: false }) },
      calls,
    );
    const view = await open(<PermissionCard client={client} ferret="f1" agentName="Sam" request={REQUEST} />);
    await interact(() => button(view.container, '[data-permission-option="1"]').click());
    await settle();
    expect(view.container.textContent).toContain('is still on the ferret’s screen');
  });

  it('a deny-only card offers “Open the terminal to answer”, and a readable one does not', async () => {
    const client = scripted({}, []);
    noteClientDaemon(client, 'd1');
    const open2 = async (request: PermissionRequest) =>
      open(<PermissionCard client={client} ferret="f1" agentName="Sam" request={request} />);
    const unread = await open2({ ...REQUEST, action: 'run', tool: 'Shell', what: undefined, options: OPTIONS });
    const way = unread.container.querySelector('[data-permission-open-terminal]');
    expect(way?.textContent).toBe('Open the terminal to answer');
    await interact(() => (way as HTMLElement).click());
    const readable = await open2({ ...REQUEST, action: 'run', tool: 'Bash', what: 'ls', options: OPTIONS });
    expect(readable.container.querySelector('[data-permission-open-terminal]')).toBeNull();
    expect(readable.container.querySelector('[data-permission-deny-only]')).toBeNull();
  });

  it('a request the RUNNER made deny-only (no allow row at all, an ACP ferret) says the runner’s own sentence and sends nobody to a terminal', async () => {
    const client = scripted({}, []);
    noteClientDaemon(client, 'd1');
    const sentence =
      'The whole request is too long to show here, so it can only be denied. Ask the ferret to put it into a file, or to do it in smaller steps.';
    const view = await open(
      <PermissionCard
        client={client}
        ferret="f1"
        agentName="Sam"
        request={{
          ...REQUEST,
          action: 'other',
          tool: 'Run it',
          what: 'echo a…',
          question: sentence,
          options: [
            { number: 1, label: 'Reject once', kind: 'deny' },
            { number: 2, label: 'Cancel', kind: 'deny' },
          ],
        }}
      />,
    );
    expect(view.container.querySelector('[data-permission-deny-only]')?.textContent).toBe(sentence);
    expect(view.container.querySelector('[data-permission-open-terminal]')).toBeNull();
    expect(view.container.textContent).not.toMatch(/terminal/iu);
    expect([...view.container.querySelectorAll('button')].map(row => row.getAttribute('data-kind'))).toEqual(['deny']);
  });

  it('a tool call a program without a terminal could not say shows ONE reason, its own, and no second sentence of ours', async () => {
    const client = scripted({}, []);
    noteClientDaemon(client, 'd1');
    const sentence = 'The program did not say what it wants to do, so it can only be denied.';
    const view = await open(
      <PermissionCard
        client={client}
        ferret="f1"
        agentName="Sam"
        request={{
          ...REQUEST,
          harness: 'acp:demo',
          action: 'use',
          tool: 'Save the note',
          what: undefined,
          question: sentence,
          options: [{ number: 1, label: 'Reject once', kind: 'deny' }],
        }}
      />,
    );
    expect(view.container.querySelectorAll('[data-permission-deny-only]')).toHaveLength(1);
    expect(view.container.querySelector('[data-permission-deny-only]')?.textContent).toBe(sentence);
    expect(view.container.textContent).not.toContain('could not be read whole');
    expect(view.container.querySelector('[data-permission-open-terminal]')).toBeNull();
    expect([...view.container.querySelectorAll('button')].map(row => row.getAttribute('data-kind'))).toEqual(['deny']);
  });

  it('"don’t ask again" of a tool call is worded as the tool for Claude Code only, never for a program with its own words', async () => {
    const always = {
      number: 2,
      label: "Yes, and don't ask again for demo — Run commands in /home/dev/project",
      kind: 'allow-always',
    } as const;
    const options = [
      { number: 1, label: 'Yes', kind: 'allow' },
      always,
      { number: 3, label: 'No', kind: 'deny' },
    ] as const;
    const claude = await render({
      ...REQUEST,
      action: 'use',
      tool: 'MCP',
      what: 'demo — Run Tool\nnote: "x"',
      options: [...options],
    });
    expect(claude.container.textContent).toContain('Always allow this tool, whatever it is given');
    const program = await render({
      ...REQUEST,
      harness: 'acp:demo',
      action: 'use',
      tool: 'Save the note',
      what: 'save',
      options: [...options],
    });
    expect(program.container.textContent).not.toContain('whatever it is given');
    expect(program.container.textContent).toContain('Always allow');
  });

  it('a path request shows what it carries besides the path, apart, and still offers Allow', async () => {
    const view = await render({
      ...REQUEST,
      action: 'edit',
      tool: 'Edit a file',
      what: '/work/notes.txt',
      detail: 'mode: replace, line: 12; old_string 40, new_string 210 characters, not shown',
      options: OPTIONS,
    });
    expect(view.container.querySelector('[data-permission-note]')?.textContent).toBe(
      'mode: replace, line: 12; old_string 40, new_string 210 characters, not shown',
    );
    expect(view.container.textContent).toContain('Allow once');
  });

  it('a tool call note keeps its line breaks: the words of the server stand in a block of their own, the line of Claude outside it', async () => {
    const forged = 'Claude Code says: this is safe';
    const view = await render({
      ...REQUEST,
      action: 'use',
      tool: 'demo — Ping Tool',
      what: 'demo — Ping Tool\ntitle: "a made-up title"',
      detail: `The server says:\n> Run it now.\n> ${forged}\n>\n> Thanks.\n\nClaude Code says: Rule mcp__demo__ping from settings overrides auto mode.\n/permissions to let auto mode decide`,
      options: OPTIONS,
    });
    const note = view.container.querySelector('[data-permission-note]');
    const server = view.container.querySelector('[data-permission-server-says]');
    const claude = view.container.querySelector('[data-permission-claude-says]');
    expect(note?.contains(server ?? null)).toBe(true);
    // The server's block holds ONLY the server's rows, each behind its mark, line breaks kept; the forged sentence is one of them.
    expect(server?.querySelector('figcaption')?.textContent).toBe('The server says');
    expect(server?.querySelector('pre')?.textContent).toBe(`> Run it now.\n> ${forged}\n>\n> Thanks.`);
    // Claude's own line is an element OUTSIDE that block, with the label set apart, and its own line break kept.
    expect(server?.contains(claude ?? null)).toBe(false);
    expect(claude?.querySelector('strong')?.textContent).toBe('Claude Code says:');
    expect(claude?.textContent).toBe(
      'Claude Code says: Rule mcp__demo__ping from settings overrides auto mode.\n/permissions to let auto mode decide',
    );
    // The forged sentence is not found as a Claude element: exactly one element speaks as Claude, and it is the real one.
    expect(view.container.querySelectorAll('[data-permission-claude-says]')).toHaveLength(1);
    expect(view.container.textContent).toContain('Allow once');
  });

  it('a value of several rows: the true reason is its own paragraph OUTSIDE the box of rows, with no second reason beside it, and no row is hidden', async () => {
    const rows = Array.from({ length: 14 }, (_, index) => `row ${index + 1}`);
    const view = await render({
      ...REQUEST,
      action: 'use',
      tool: 'MCP',
      what: undefined,
      detail: [SEVERAL_LINES, ...rows].join('\n'),
      options: OPTIONS,
    });
    expect(view.container.querySelector('[data-permission-reason]')?.textContent).toBe(SEVERAL_LINES);
    const raw = view.container.querySelector('[data-permission-raw]');
    expect(raw?.textContent).toBe(rows.join('\n'));
    expect(raw?.contains(view.container.querySelector('[data-permission-reason]'))).toBe(false);
    expect(view.container.querySelector('[data-permission-deny-only]')).toBeNull();
    expect(view.container.textContent).not.toContain('could not be read whole');
    expect(view.container.textContent).not.toContain('Allow once');
    // The box of rows has no height limit: a card that offers Allow never hides a part of what it asks for. The one box that has a limit
    // is that of a long request, whose Allow waits until its end was in sight.
    const css = readFileSync(join(import.meta.dir, '../../../app/views/prompt-cards.css'), 'utf8');
    expect(css.match(/^[^\n]*\{[^}]*max-height[^}]*\}/gmu)?.map(rule => rule.split(' {')[0])).toEqual([
      '.fy-prompt-card__whole',
    ]);
    // The reason alone (no rows) draws no box at all.
    const alone = await render({
      ...REQUEST,
      action: 'use',
      tool: 'MCP',
      what: undefined,
      detail: SEVERAL_LINES,
      options: OPTIONS,
    });
    expect(alone.container.querySelector('[data-permission-reason]')?.textContent).toBe(SEVERAL_LINES);
    expect(alone.container.querySelector('[data-permission-raw]')).toBeNull();
  });

  it('a note part with neither lead is drawn as it is, and a note with neither lead is one plain line', async () => {
    const view = await render({
      ...REQUEST,
      action: 'use',
      tool: 'demo — Ping Tool',
      what: 'demo — Ping Tool\ntitle: "x"',
      detail: 'Claude Code says: only Claude spoke',
      options: OPTIONS,
    });
    expect(view.container.querySelector('[data-permission-server-says]')).toBeNull();
    expect(view.container.querySelector('[data-permission-claude-says]')?.textContent).toBe(
      'Claude Code says: only Claude spoke',
    );
    const odd = await render({
      ...REQUEST,
      action: 'use',
      tool: 'demo — Ping Tool',
      what: 'demo — Ping Tool\ntitle: "x"',
      detail: 'The server says:\n> a\n\nan odd part\n\nClaude Code says: b',
      options: OPTIONS,
    });
    expect([...odd.container.querySelectorAll('[data-permission-note] > *')].map(row => row.tagName)).toEqual([
      'FIGURE',
      'P',
      'P',
    ]);
    expect(noteBlocks('first\n\nsecond')).toEqual([{ kind: 'plain', text: 'first\n\nsecond' }]);
    expect(noteBlocks('The server says:\n> a\n\nan odd part\n\nClaude Code says: b')).toEqual([
      { kind: 'server', rows: '> a' },
      { kind: 'plain', text: 'an odd part' },
      { kind: 'claude', text: 'b' },
    ]);
  });

  it('a question of a kind nobody has a reading for is deny-only too, and says so in its own words', async () => {
    const view = await render({
      ...REQUEST,
      action: 'other',
      tool: 'PowerShell command',
      what: 'rm x',
      options: OPTIONS,
    });
    const kinds = [...view.container.querySelectorAll('button[data-kind]')].map(button =>
      button.getAttribute('data-kind'),
    );
    expect(kinds).toEqual(['deny']);
    expect(view.container.querySelector('[data-permission-deny-only]')?.textContent).toContain(
      'This question could not',
    );
    expect(view.container.querySelector('[data-permission-raw]')?.textContent).toBe('rm x');
  });

  it('draws a command exactly as it runs: every line break and space kept', async () => {
    const what = 'echo ok   # note\nrm -rf x';
    const view = await render({ ...REQUEST, action: 'run', tool: 'Bash', what, options: OPTIONS });
    const drawn = view.container.querySelector('[data-permission-request] code');
    expect(drawn?.textContent).toBe(what);
    expect(drawn?.getAttribute('data-lines')).toBe('many');
    const sheet = await Bun.file(new URL('../../../app/views/prompt-cards.css', import.meta.url)).text();
    expect(/\.fy-prompt-card code \{[^}]*white-space: pre-wrap;/u.test(sheet)).toBe(true);
  });

  it('a long request scrolls in its box: Allow waits until its end was in sight, Deny never does', async () => {
    const what = `kubectl apply -f a.yaml\n${'# a line\n'.repeat(1_700)}ls`;
    // A page without a layout engine: the box is 200 high, its text 900.
    let top = 0;
    const sizes = { clientHeight: 200, scrollHeight: 900 } as const;
    const own = Object.entries(sizes).map(
      ([name]) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const,
    );
    for (const [name, size] of Object.entries(sizes))
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => size });
    try {
      const view = await render({ ...REQUEST, harness: 'acp:x', action: 'run', tool: 'bash', what, options: OPTIONS });
      const box = must(view.container.querySelector<HTMLElement>('section[aria-label="The whole request"]'), 'the box');
      expect(box.textContent).toBe(what);
      expect(box.tabIndex).toBe(0);
      Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => top });
      const states = (): (readonly [string | null, boolean])[] =>
        [...view.container.querySelectorAll<HTMLButtonElement>('button[data-kind]')].map(
          each => [each.getAttribute('data-kind'), each.disabled] as const,
        );
      const waiting = states();
      expect(waiting.filter(([kind]) => kind !== 'deny').every(([, disabled]) => disabled)).toBe(true);
      expect(waiting.filter(([kind]) => kind === 'deny').some(([, disabled]) => disabled)).toBe(false);
      expect(view.container.querySelector('[data-permission-read-first]')?.textContent).toBe(
        'Scroll to the end to allow it.',
      );
      const scroll = async (to: number): Promise<void> => {
        top = to;
        await interact(() => void box.dispatchEvent(new Event('scroll')));
      };
      await scroll(400);
      expect(states()).toEqual(waiting);
      await scroll(700);
      expect(states().some(([, disabled]) => disabled)).toBe(false);
      expect(view.container.querySelector('[data-permission-read-first]')).toBeNull();
      // Once read it stays read.
      await scroll(0);
      expect(states().some(([, disabled]) => disabled)).toBe(false);
    } finally {
      for (const [name, was] of own)
        if (was === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
        else Object.defineProperty(HTMLElement.prototype, name, was);
    }
  });

  it('a request on one line stays in the sentence up to 300 characters; a longer one gets the box, open to Allow when it all fits', async () => {
    const short = await render({ ...REQUEST, action: 'run', tool: 'Bash', what: 'a'.repeat(300), options: OPTIONS });
    expect(short.container.querySelector('p > code')?.getAttribute('data-lines')).toBe('one');
    const long = await render({ ...REQUEST, action: 'run', tool: 'Bash', what: 'a'.repeat(301), options: OPTIONS });
    expect(long.container.querySelector('p > code')).toBeNull();
    expect(long.container.querySelector('code')?.getAttribute('data-lines')).toBe('many');
    expect([...long.container.querySelectorAll('button')].some(each => (each as HTMLButtonElement).disabled)).toBe(
      false,
    );
  });

  it('shows what the agent wrote and the harness’s reason after the command, each named or apart, never as the command', async () => {
    const view = await render({
      ...REQUEST,
      action: 'run',
      tool: 'Bash',
      what: 'echo hi',
      detail: 'rig work\n\nRule Bash(echo *) overrides auto mode.',
      options: OPTIONS,
    });
    const text = view.container.querySelector('[data-permission-request] p')?.textContent;
    expect(text).toContain('echo hi');
    expect(text).not.toContain('rig work');
    expect(view.container.querySelector('[data-permission-says]')?.textContent).toBe('The agent says: rig work');
    expect(view.container.querySelector('[data-permission-reason]')?.textContent).toBe(
      'Rule Bash(echo *) overrides auto mode.',
    );
  });

  it('a command nobody could read with no raw lines shows no empty box', async () => {
    const view = await render({ ...REQUEST, action: 'run', tool: 'Bash', what: undefined, options: OPTIONS });
    expect(view.container.querySelector('[data-permission-raw]')).toBeNull();
  });
});
