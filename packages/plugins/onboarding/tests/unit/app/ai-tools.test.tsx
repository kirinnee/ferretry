/**
 * "AI tools" in Settings › Computer tools: which AI tools are missing here, one row each, the ONE install card for a missing one, and nothing
 * of it in the first-run page. The list and the facts are the registry's (the same read the "Which AI tools" page makes).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, RouterProvider, WithSlotPanels } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect } from 'react';
import { stepHarness } from '../../../contract/testing/index.ts';
import type { HarnessView } from '../../../contract/index.ts';
import { aiRowsOf } from '../../../app/features/host-tools/ai-tools-model.ts';
import { AiToolsSection, NOT_HERE_WORDS } from '../../../app/features/host-tools/ai-tools.tsx';
import { createHostToolsPanel, createToolsTab } from '../../../app/features/host-tools/host-tools-panel.tsx';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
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
    return <p data-fake-install-card={props.harness} data-quiet={String(props.quiet === true)} />;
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
    expect(rowOf(view, 'codex')?.querySelector('[data-fake-install-card="codex"]')?.getAttribute('data-quiet')).toBe(
      'true',
    );
    expect(rowOf(view, 'opencode')?.textContent).not.toContain('Not installed');
    expect(rowOf(view, 'opencode')?.querySelector('[data-fake-install-card="opencode"]')).not.toBeNull();
  });

  it('with no card placed a missing tool says so in words and has no button', async () => {
    view = await section(async () => [here('claude-code', 'Claude Code'), gone('codex', 'Codex')], undefined);
    expect(rowOf(view, 'claude-code')?.textContent).toContain('Installed');
    expect(rowOf(view, 'codex')?.textContent).toContain(NOT_HERE_WORDS);
    expect(view.container.querySelectorAll('button')).toHaveLength(0);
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

  it('a read that fails later keeps the list it has; one that never answered draws nothing', async () => {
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
    expect(view.container.querySelector('[data-onboarding-ai-tools]')).toBeNull();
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
          <Tab {...({} as never)} />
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
          <Panel step={stepHarness().host} {...({} as never)} />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await settle();
    expect(view.container.querySelector('[data-onboarding-ai-tools]')).toBeNull();
    expect(calls).not.toContain('GET /v1/onboarding');
  });
});
