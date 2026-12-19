import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { type HostToolRow, type HostToolsView, HostToolsViewSchema } from '../../../contract/index.ts';
import { stepHarness } from '../../../contract/testing/index.ts';
import { HostToolsPage } from '../../../app/features/host-tools/host-tools-page.tsx';
import { hostToolsPage } from '../../../app/features/host-tools/host-tools-model.ts';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const row = (over: Partial<HostToolRow> & Pick<HostToolRow, 'id'>): HostToolRow => ({
  label: over.id,
  state: 'present',
  needed: 'optional',
  line: `${over.id} is here.`,
  ...over,
});
const viewOf = (tools: readonly HostToolRow[]): HostToolsView =>
  HostToolsViewSchema.parse({ platform: 'linux', tools });

const tmuxGone = row({
  id: 'tmux',
  state: 'missing',
  needed: 'required',
  line: 'Claude Code and Codex ferrets need tmux, and it is not on this machine.',
  fix: 'Install it with `sudo apt install tmux`.',
});
const cloudGone = row({
  id: 'cloudflared',
  state: 'missing',
  line: 'The tunnel carrier needs cloudflared, and it is not on this machine. Relay works without it.',
  fix: 'Leave it: nothing else changes.',
});

describe('hostToolsPage (the decision)', () => {
  it('hides when every tool is here', () => {
    expect(hostToolsPage({ kind: 'view', view: viewOf([row({ id: 'tmux' }), row({ id: 'git' })]) })).toEqual({
      kind: 'hide',
    });
  });

  it('lists a required gap before an optional one', () => {
    const page = hostToolsPage({ kind: 'view', view: viewOf([cloudGone, tmuxGone]) });
    expect(page).toMatchObject({ kind: 'show', outcome: 'required' });
    if (page.kind === 'show') expect(page.rows.map(r => r.id)).toEqual(['tmux', 'cloudflared']);
  });

  it('an optional-only gap says everything needed is here', () => {
    const page = hostToolsPage({ kind: 'view', view: viewOf([cloudGone]) });
    expect(page).toMatchObject({ kind: 'show', outcome: 'optional' });
    if (page.kind === 'show') expect(page.intro).toContain('Everything needed is here');
  });

  it('a failed read says it could not check and claims nothing about any tool', () => {
    const page = hostToolsPage({ kind: 'unreadable' });
    expect(page).toMatchObject({ kind: 'show', outcome: 'unreadable', rows: [] });
  });
});

describe('HostToolsPage', () => {
  it('skips itself as not-needed, drawing nothing, when nothing is missing', async () => {
    const harness = stepHarness();
    view = await mount(<HostToolsPage step={harness.host} read={async () => viewOf([row({ id: 'tmux' })])} />);
    expect(harness.decision).toBe('skipped');
    expect(harness.skippedWhy).toBe('not-needed');
    expect(view.container.textContent).toBe('');
  });

  it('shows each missing tool as one sentence and the line that fixes it, and lifts the loading cover', async () => {
    const harness = stepHarness();
    view = await mount(
      <HostToolsPage step={harness.host} read={async () => viewOf([tmuxGone, cloudGone, row({ id: 'git' })])} />,
    );
    expect(harness.decision).toBe('shown');
    const text = view.container.textContent ?? '';
    expect(text).toContain('Claude Code and Codex ferrets need tmux');
    expect(text).toContain('sudo apt install tmux');
    expect(text).toContain('Relay works without it');
    expect(text).not.toContain('git is here');
    expect(view.container.querySelectorAll('[data-tool]').length).toBe(2);
    expect(harness.count('done')).toBe(0);
  });

  it('a machine that does not answer shows "Couldn’t check" with a retry, and the retry reads again', async () => {
    const harness = stepHarness();
    let reads = 0;
    const read = async (): Promise<HostToolsView> => {
      reads += 1;
      if (reads === 1) throw new Error('offline');
      return viewOf([tmuxGone]);
    };
    view = await mount(<HostToolsPage step={harness.host} read={read} />);
    expect(view.container.querySelector('[data-testid="host-tools-step"]')?.getAttribute('data-outcome')).toBe(
      'unreadable',
    );
    expect(view.container.textContent).toContain('Couldn’t check');
    await interact(() => view?.container.querySelector<HTMLButtonElement>('[data-host-tools-again]')?.click());
    expect(reads).toBe(2);
    expect(view.container.querySelector('[data-testid="host-tools-step"]')?.getAttribute('data-outcome')).toBe(
      'required',
    );
  });

  it('"Check again" after the person installed the tool hides the page', async () => {
    const harness = stepHarness();
    let installed = false;
    const read = async (): Promise<HostToolsView> => viewOf([installed ? row({ id: 'tmux' }) : tmuxGone]);
    view = await mount(<HostToolsPage step={harness.host} read={read} />);
    installed = true;
    await interact(() => view?.container.querySelector<HTMLButtonElement>('[data-host-tools-again]')?.click());
    expect(view.container.textContent).toBe('');
    expect(harness.skippedWhy).toBe('not-needed');
  });
});
