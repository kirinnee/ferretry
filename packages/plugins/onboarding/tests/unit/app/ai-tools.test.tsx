/**
 * "AI tools" in Settings › Computer tools: which AI tools are missing here, one row each, the ONE install card for a missing one, and nothing
 * of it in the first-run page. The list and the facts are the registry's (the same read the "Which AI tools" page makes).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
  RouterProvider,
  WithSlotPanels,
} from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useState } from 'react';
import { stepHarness } from '../../../contract/testing/index.ts';
import type { HarnessView } from '../../../contract/index.ts';
import { aiRowsOf } from '../../../app/features/host-tools/ai-tools-model.ts';
import {
  AI_TOOLS_UNREADABLE,
  AiToolsSection,
  NOT_CHECKED_LINE,
  NOT_HERE_WORDS,
} from '../../../app/features/host-tools/ai-tools.tsx';
import { createHostToolsPanel, createToolsTab } from '../../../app/features/host-tools/host-tools-panel.tsx';

ensureDom();

let view: Mounted | undefined;
let clock: ManualClock | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  clock?.restore();
  clock = undefined;
});

const here = (key: string, label: string, version = '1.0.0'): HarnessView => ({
  key,
  label,
  install: { found: true, version },
});
const gone = (key: string, label: string, reason = 'It is not on this computer.'): HarnessView => ({
  key,
  label,
  install: { found: false, reason },
});
const unread = (key: string, label: string): HarnessView => ({ key, label });
const builtin = (key: string): HarnessView => ({
  key,
  label: key,
  install: { found: true, version: '1' },
  builtin: { mode: key.endsWith('free') ? 'free' : 'strict', strongModels: [] },
});

describe('the rows (pure)', () => {
  it('leaves the built-in agents out, keeps the tool order, and says what the registry says', () => {
    const rows = aiRowsOf(
      [
        builtin('ferretry-free'),
        gone('codex', 'Codex'),
        here('claude-code', 'Claude Code', '2.1.0'),
        builtin('ferretry-strict'),
      ],
      {},
    );
    expect(rows.map(row => [row.key, row.state])).toEqual([
      ['claude-code', 'here'],
      ['codex', 'missing'],
    ]);
    expect(rows[0]?.version).toBe('2.1.0');
    expect(rows[1]?.reason).toBe('It is not on this computer.');
  });

  it('a look that did not come out is unchecked, never missing; a reason that names a path is not shown', () => {
    const rows = aiRowsOf(
      [
        unread('codex', 'Codex'),
        gone('claude-code', 'Claude Code', 'could not be checked'),
        gone('antigravity', 'Antigravity', 'Not found at /home/x/bin/agy'),
      ],
      {},
    );
    expect(Object.fromEntries(rows.map(row => [row.key, row.state]))).toEqual({
      codex: 'unchecked',
      'claude-code': 'unchecked',
      antigravity: 'missing',
    });
    expect(rows.find(row => row.key === 'antigravity')?.reason).toBeUndefined();
  });

  it('the card saying HERE beats an older registry answer; the card saying missing or not knowing never beats a registry that says here', () => {
    const missing = [gone('codex', 'Codex')];
    expect(aiRowsOf(missing, { codex: true })[0]?.state).toBe('here');
    expect(aiRowsOf(missing, { codex: false })[0]?.state).toBe('missing');
    expect(aiRowsOf(missing, { codex: undefined })[0]?.state).toBe('missing');
    expect(aiRowsOf([here('codex', 'Codex')], { codex: false })[0]?.state).toBe('here');
    expect(aiRowsOf([here('codex', 'Codex')], {})[0]?.state).toBe('here');
  });

  it('no list at all when only built-in agents are listed', () => {
    expect(aiRowsOf([builtin('ferretry-free')], {})).toEqual([]);
  });
});

/** The install card as Runtimes places it in `logins.missing-tool`: it reports what it found, and says whether it was told to be quiet. */
const card = (found: boolean | undefined, installed = false) => ({
  plugin: 'runtimes',
  id: 'missing-tool',
  view: (props: {
    harness?: string;
    onChecked?: (here: boolean | undefined) => void;
    onInstalled?: () => void;
    quiet?: boolean;
  }) => {
    const { onChecked, onInstalled } = props;
    useEffect(() => {
      onChecked?.(found);
      if (installed) onInstalled?.();
    }, [onChecked, onInstalled]);
    return (
      <p
        data-fake-install-card={props.harness}
        data-quiet={String(props.quiet === true)}
        data-bare={String((props as { bare?: boolean }).bare === true)}
      />
    );
  },
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await interact(async () => await Promise.resolve());
};

const section = async (
  harnesses: () => Promise<readonly HarnessView[]>,
  panels: readonly ReturnType<typeof card>[] | undefined,
  extra: { looks?: number } = {},
) => {
  window.history.pushState({}, '', '/d/box/settings/onboarding/tools');
  const mounted = await mount(
    <WithSlotPanels slots={panels === undefined ? {} : { 'logins.missing-tool': panels }}>
      <RouterProvider>
        <AiToolsSection daemon="box" read={harnesses} recheckMs={5} {...extra} />
      </RouterProvider>
    </WithSlotPanels>,
  );
  await settle();
  return mounted;
};
const rowOf = (mounted: Mounted, key: string) =>
  mounted.container.querySelector<HTMLElement>(`[data-ai-tool="${key}"]`);

describe('the section', () => {
  it('shows an installed, a missing and an unread tool side by side: a card for the last two, quiet, none for the first', async () => {
    view = await section(
      async () => [here('claude-code', 'Claude Code'), gone('codex', 'Codex'), unread('opencode', 'OpenCode')],
      [card(undefined)],
    );
    expect(view.container.querySelector('h2')?.textContent).toBe('AI tools');
    expect(rowOf(view, 'claude-code')?.getAttribute('data-state')).toBe('here');
    expect(rowOf(view, 'claude-code')?.textContent).toContain('Installed');
    expect(rowOf(view, 'claude-code')?.querySelector('[data-fake-install-card]')).toBeNull();
    expect(rowOf(view, 'codex')?.getAttribute('data-state')).toBe('missing');
    expect(rowOf(view, 'codex')?.textContent).toContain('Not installed');
    // said once: with a card placed neither the registry's reason nor "Not on this computer" repeats what the badge and the card say
    expect(rowOf(view, 'codex')?.textContent).not.toContain('It is not on this computer.');
    expect(rowOf(view, 'codex')?.textContent).not.toContain(NOT_HERE_WORDS);
    expect(rowOf(view, 'codex')?.querySelector('[data-fake-install-card="codex"]')?.getAttribute('data-quiet')).toBe(
      'true',
    );
    expect(rowOf(view, 'opencode')?.textContent).not.toContain('Not installed');
    expect(rowOf(view, 'opencode')?.querySelector('[data-fake-install-card="opencode"]')).not.toBeNull();
  });

  it('with no card placed a missing tool says why in the registry’s words, or "Not on this computer" when it has none, and has no button', async () => {
    view = await section(
      async () => [
        here('claude-code', 'Claude Code'),
        gone('codex', 'Codex'),
        gone('antigravity', 'Antigravity', 'Not found at /home/x/bin/agy'),
      ],
      undefined,
    );
    expect(rowOf(view, 'claude-code')?.textContent).toContain('Installed');
    expect(rowOf(view, 'codex')?.textContent).toContain('It is not on this computer.');
    expect(rowOf(view, 'codex')?.textContent).not.toContain(NOT_HERE_WORDS);
    expect(rowOf(view, 'antigravity')?.textContent).toContain(NOT_HERE_WORDS);
    expect(view.container.querySelectorAll('button')).toHaveLength(0);
  });

  it('five missing tools open the page with ONE read of the registry (and at most one more)', async () => {
    let reads = 0;
    view = await section(async () => {
      reads += 1;
      return ['claude-code', 'codex', 'opencode', 'antigravity', 'copilot'].map(key => gone(key, key));
    }, [card(false)]);
    await settle();
    expect(reads).toBeLessThanOrEqual(2);
    expect(view.container.querySelectorAll('[data-fake-install-card]')).toHaveLength(5);
  });

  it('a tool removed later: after Check again what the card said is forgotten, so the row is missing again', async () => {
    const found = { value: true as boolean };
    const Cardish = {
      plugin: 'runtimes',
      id: 'missing-tool',
      view: (props: { harness?: string; onChecked?: (here: boolean | undefined) => void }) => {
        const { onChecked } = props;
        useEffect(() => onChecked?.(found.value), [onChecked]);
        return <p data-fake-install-card={props.harness} />;
      },
    };
    function Page() {
      const [looks, setLooks] = useState(0);
      return (
        <>
          <button type="button" data-again onClick={() => setLooks(count => count + 1)} />
          <AiToolsSection daemon="box" read={async () => [gone('codex', 'Codex')]} looks={looks} recheckMs={5} />
        </>
      );
    }
    window.history.pushState({}, '', '/d/box/settings/onboarding/tools');
    view = await mount(
      <WithSlotPanels slots={{ 'logins.missing-tool': [Cardish] }}>
        <RouterProvider>
          <Page />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await settle();
    expect(rowOf(view, 'codex')?.getAttribute('data-state')).toBe('here');
    found.value = false;
    await interact(async () => must(view?.container.querySelector<HTMLElement>('[data-again]'), 'the button').click());
    await settle();
    expect(rowOf(view, 'codex')?.getAttribute('data-state')).toBe('missing');
  });

  it('a registry that cannot be read says so under the heading; while it is being read nothing is drawn', async () => {
    view = await section(() => new Promise<never>(() => undefined), [card(undefined)]);
    expect(view.container.querySelector('[data-onboarding-ai-tools]')).toBeNull();
    await view.unmount();
    view = await section(async () => Promise.reject(new Error('no answer')), [card(undefined)]);
    expect(view.container.querySelector('h2')?.textContent).toBe('AI tools');
    expect(view.container.textContent).toContain(AI_TOOLS_UNREADABLE);
  });

  it('no list at all is no section: no heading either', async () => {
    view = await section(async () => [builtin('ferretry-free'), builtin('ferretry-strict')], [card(undefined)]);
    expect(view.container.querySelector('[data-onboarding-ai-tools]')).toBeNull();
    expect(view.container.querySelector('h2')).toBeNull();
  });

  it('a registry that answers "missing" every time while the card says HERE: Installed, and no empty gap where the card was', async () => {
    let reads = 0;
    view = await section(async () => {
      reads += 1;
      return [gone('codex', 'Codex')];
    }, [card(true)]);
    await settle();
    expect(reads).toBeGreaterThanOrEqual(2);
    const row = must(rowOf(view, 'codex'), 'the codex row');
    expect(row.getAttribute('data-state')).toBe('here');
    expect(row.textContent).toContain('Installed');
    expect(row.querySelector('[data-ai-tool-install]')).toBeNull();
  });

  it('after the card installs, the row turns to Installed without a reload and asks the registry again', async () => {
    let installed = false;
    let reads = 0;
    view = await section(async () => {
      reads += 1;
      return [installed ? here('codex', 'Codex') : gone('codex', 'Codex')];
    }, [card(false, true)]);
    const before = reads;
    installed = true;
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    await settle();
    expect(rowOf(view, 'codex')?.getAttribute('data-state')).toBe('here');
    expect(reads).toBeGreaterThanOrEqual(before);
  });

  it('a read that fails later keeps the list it has; one that never answered says so', async () => {
    let calls = 0;
    view = await section(
      async () => {
        calls += 1;
        if (calls > 1) throw new Error('no answer');
        return [here('claude-code', 'Claude Code')];
      },
      [card(undefined)],
      { looks: 0 },
    );
    expect(rowOf(view, 'claude-code')).not.toBeNull();
    await view.unmount();
    view = await section(async () => Promise.reject(new Error('no answer')), [card(undefined)]);
    expect(view.container.querySelector('[data-ai-tools-unreadable]')).not.toBeNull();
  });
});

describe('while an install runs', () => {
  it('the card is drawn bare, and its badge says Installing… while the card installs, Not installed again after a failure', async () => {
    const drive: { working?: (on: boolean) => void } = {};
    const Cardish = {
      plugin: 'runtimes',
      id: 'missing-tool',
      view: (props: { harness?: string; onWorking?: (on: boolean) => void; bare?: boolean }) => {
        drive.working = props.onWorking;
        return <p data-fake-install-card={props.harness} data-bare={String(props.bare === true)} />;
      },
    };
    view = await section(async () => [gone('codex', 'Codex')], [Cardish as never]);
    const badge = () => rowOf(view as Mounted, 'codex')?.textContent ?? '';
    expect(rowOf(view, 'codex')?.querySelector('[data-fake-install-card]')?.getAttribute('data-bare')).toBe('true');
    expect(badge()).toContain('Not installed');
    await interact(async () => drive.working?.(true));
    expect(badge()).toContain('Installing…');
    expect(badge()).not.toContain('Not installed');
    expect(rowOf(view, 'codex')?.querySelector('[data-fake-install-card]')).not.toBeNull();
    await interact(async () => drive.working?.(false));
    expect(badge()).toContain('Not installed');
  });
});

/** Lets `ms` of the manual clock pass, one millisecond at a time, so a timer that an answer arms in between still runs in its turn. */
const nap = async (ms: number): Promise<void> => {
  clock ??= installManualClock();
  for (let passed = 0; passed < ms; passed++) await interact(async () => clock?.advance(1));
};

/** A registry that answers when the test says so, and counts how many reads run at once. */
const slowRegistry = () => {
  const waiting: ((answer: readonly HarnessView[]) => void)[] = [];
  const count = { reads: 0, open: 0, mostAtOnce: 0 };
  const read = (): Promise<readonly HarnessView[]> => {
    count.reads += 1;
    count.open += 1;
    count.mostAtOnce = Math.max(count.mostAtOnce, count.open);
    return new Promise(resolve =>
      waiting.push(answer => {
        count.open -= 1;
        resolve(answer);
      }),
    );
  };
  return { read, count, answer: (answer: readonly HarnessView[]) => waiting.shift()?.(answer) };
};

describe('one read at a time, and the tries end', () => {
  it('a read slower than the pause is never thrown away and never doubled: the answer is taken, the next read follows it', async () => {
    clock = installManualClock();
    const registry = slowRegistry();
    window.history.pushState({}, '', '/d/box/settings/onboarding/tools');
    view = await mount(
      <WithSlotPanels slots={{}}>
        <RouterProvider>
          <AiToolsSection daemon="box" read={registry.read} recheckMs={5} />
        </RouterProvider>
      </WithSlotPanels>,
    );
    // far longer than several pauses: still ONE read, asked once
    await nap(60);
    expect(registry.count.reads).toBe(1);
    await interact(async () => registry.answer([unread('codex', 'Codex')]));
    expect(rowOf(view, 'codex')?.textContent).toContain('Checking…');
    // the next read starts a pause AFTER the answer, and the second answer says it is here
    await nap(40);
    expect(registry.count.reads).toBe(2);
    await interact(async () => registry.answer([here('codex', 'Codex')]));
    expect(rowOf(view, 'codex')?.textContent).toContain('Installed');
    await nap(60);
    expect(registry.count.reads).toBe(2);
    expect(registry.count.mostAtOnce).toBe(1);
  });

  it('a tool that can never be looked at is asked for about ten times, at growing pauses, then the row says so; Check again starts anew', async () => {
    clock = installManualClock();
    let reads = 0;
    function Page() {
      const [looks, setLooks] = useState(0);
      return (
        <>
          <button type="button" data-again onClick={() => setLooks(count => count + 1)} />
          <AiToolsSection
            daemon="box"
            read={async () => {
              reads += 1;
              return [unread('codex', 'Codex')];
            }}
            looks={looks}
            recheckMs={1}
          />
        </>
      );
    }
    window.history.pushState({}, '', '/d/box/settings/onboarding/tools');
    view = await mount(
      <WithSlotPanels slots={{}}>
        <RouterProvider>
          <Page />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await nap(300);
    expect(reads).toBe(10);
    const row = must(rowOf(view, 'codex'), 'the codex row');
    expect(row.textContent).not.toContain('Checking…');
    expect(row.textContent).toContain('Not checked');
    expect(row.textContent).toContain(NOT_CHECKED_LINE);
    await nap(100);
    expect(reads).toBe(10);
    await interact(async () => must(view?.container.querySelector<HTMLElement>('[data-again]'), 'the button').click());
    await nap(100);
    expect(reads).toBeGreaterThan(10);
  });

  it('Check again during a running read starts no second read: one more follows the answer', async () => {
    clock = installManualClock();
    const registry = slowRegistry();
    function Page() {
      const [looks, setLooks] = useState(0);
      return (
        <>
          <button type="button" data-again onClick={() => setLooks(count => count + 1)} />
          <AiToolsSection daemon="box" read={registry.read} looks={looks} recheckMs={5} />
        </>
      );
    }
    window.history.pushState({}, '', '/d/box/settings/onboarding/tools');
    view = await mount(
      <WithSlotPanels slots={{}}>
        <RouterProvider>
          <Page />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await interact(async () => must(view?.container.querySelector<HTMLElement>('[data-again]'), 'the button').click());
    await nap(30);
    expect(registry.count.reads).toBe(1);
    await interact(async () => registry.answer([gone('codex', 'Codex')]));
    await nap(20);
    expect(registry.count.reads).toBe(2);
    expect(registry.count.mostAtOnce).toBe(1);
    await interact(async () => registry.answer([gone('codex', 'Codex')]));
    expect(rowOf(view, 'codex')?.getAttribute('data-state')).toBe('missing');
  });

  it('an install that ended while a read ran: that read is older than the install, its answer is thrown away and one more read follows', async () => {
    clock = installManualClock();
    const registry = slowRegistry();
    const told: { installed?: () => void } = {};
    const Cardish = {
      plugin: 'runtimes',
      id: 'missing-tool',
      view: (props: { harness?: string; onInstalled?: () => void }) => {
        told.installed = props.onInstalled;
        return <p data-fake-install-card={props.harness} />;
      },
    };
    function Page() {
      const [looks, setLooks] = useState(0);
      return (
        <>
          <button type="button" data-again onClick={() => setLooks(count => count + 1)} />
          <AiToolsSection daemon="box" read={registry.read} looks={looks} recheckMs={5} />
        </>
      );
    }
    window.history.pushState({}, '', '/d/box/settings/onboarding/tools');
    view = await mount(
      <WithSlotPanels slots={{ 'logins.missing-tool': [Cardish] }}>
        <RouterProvider>
          <Page />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await interact(async () => registry.answer([gone('codex', 'Codex')]));
    expect(rowOf(view, 'codex')?.getAttribute('data-state')).toBe('missing');
    // a second read is on its way when the install ends: the answer of that read is older than the install
    await interact(async () => must(view?.container.querySelector<HTMLElement>('[data-again]'), 'the button').click());
    await nap(10);
    expect(registry.count.open).toBe(1);
    await interact(async () => told.installed?.());
    // the old answer would take the row away (an empty list); thrown away, the row stays
    await interact(async () => registry.answer([]));
    expect(rowOf(view, 'codex')).not.toBeNull();
    await nap(10);
    expect(registry.count.open).toBe(1);
    await interact(async () => registry.answer([here('codex', 'Codex')]));
    expect(rowOf(view, 'codex')?.textContent).toContain('Installed');
    expect(registry.count.mostAtOnce).toBe(1);
  });
});

describe('the words of the badge over an install', () => {
  it('a row still "Checking…" says Installing… while its card installs', async () => {
    const drive: { working?: (on: boolean) => void } = {};
    const Cardish = {
      plugin: 'runtimes',
      id: 'missing-tool',
      view: (props: { harness?: string; onWorking?: (on: boolean) => void }) => {
        drive.working = props.onWorking;
        return <p data-fake-install-card={props.harness} />;
      },
    };
    view = await section(async () => [unread('codex', 'Codex')], [Cardish as never]);
    const badge = () => rowOf(view as Mounted, 'codex')?.textContent ?? '';
    await interact(async () => drive.working?.(true));
    expect(badge()).toContain('Installing…');
    expect(badge()).not.toContain('Checking…');
  });
});

describe('where it stands', () => {
  const HARNESSES = [here('claude-code', 'Claude Code'), gone('codex', 'Codex')];
  const machine = (tools: 'unreadable' | 'ok') => {
    const calls: string[] = [];
    const client = {
      call: async (route: string) => {
        calls.push(route);
        if (route === 'GET /v1/onboarding') return { steps: [], complete: false, setUp: false, harnesses: HARNESSES };
        if (route === 'GET /v1/onboarding/tools') throw new Error(tools === 'unreadable' ? 'no answer' : 'unused');
        throw new Error(`unexpected ${route}`);
      },
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    return { client, calls };
  };

  it('Settings draws the AI tools even when the computer’s own tools cannot be read, and Check again reads both lists', async () => {
    const { client, calls } = machine('unreadable');
    const Tab = createToolsTab(client);
    window.history.pushState({}, '', '/d/box/settings/onboarding/tools');
    view = await mount(
      <WithSlotPanels slots={{ 'logins.missing-tool': [card(undefined)] }}>
        <RouterProvider>
          <Tab {...({} as Parameters<typeof Tab>[0])} />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await settle();
    expect(view.container.querySelector('[data-ai-tool="codex"]')).not.toBeNull();
    const harnessReads = () => calls.filter(route => route === 'GET /v1/onboarding').length;
    const toolReads = () => calls.filter(route => route === 'GET /v1/onboarding/tools').length;
    const before = [harnessReads(), toolReads()];
    await interact(async () =>
      must(view?.container.querySelector<HTMLElement>('[data-tools-again]'), 'Check again').click(),
    );
    await settle();
    expect(toolReads()).toBeGreaterThan(before[1] as number);
    expect(harnessReads()).toBeGreaterThan(before[0] as number);
  });

  it('the first-run page has no such section and never reads the registry for it', async () => {
    const { client, calls } = machine('unreadable');
    const Panel = createHostToolsPanel(client);
    view = await mount(
      <WithSlotPanels slots={{ 'logins.missing-tool': [card(undefined)] }}>
        <RouterProvider>
          <Panel {...({} as Parameters<typeof Panel>[0])} step={stepHarness().host} />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await settle();
    expect(view.container.querySelector('[data-onboarding-ai-tools]')).toBeNull();
    expect(calls).not.toContain('GET /v1/onboarding');
  });
});
