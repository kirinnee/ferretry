import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { InstallingView } from '../../../app/features/setup-flow/installing-view.tsx';
import type { InstallingRow } from '../../../app/features/setup-flow/installing-model.ts';

ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const MB = 1024 * 1024;
const row = (
  key: string,
  label: string,
  stage: InstallingRow['stage'],
  extra: Partial<InstallingRow> = {},
): InstallingRow => ({
  key,
  label,
  stage,
  ...extra,
});
const q = (selector: string): Element | null => view?.container.querySelector(selector) ?? null;
const all = (selector: string): Element[] => [...(view?.container.querySelectorAll(selector) ?? [])];

describe('the rows', () => {
  it('say the label, never the key, then ONE word', async () => {
    view = await mount(
      <InstallingView rows={[row('claude-code', 'Claude Code', 'done'), row('codex', 'Codex', 'waiting')]} />,
    );
    const first = q('[data-install-item="claude-code"]');
    expect(first?.textContent).toBe('Claude CodeReady');
    expect(view.container.textContent).not.toContain('claude-code');
    expect(q('[data-install-item="codex"] [data-installing-word]')?.textContent).toBe('Waiting');
  });

  it('say "84 of 169 MB" and draw a thin bar only while both numbers are known; otherwise the word, no bar, no percentage', async () => {
    view = await mount(
      <InstallingView
        rows={[
          row('codex', 'Codex', 'installing', { bytes: { received: 84 * MB, total: 169 * MB } }),
          row('kiro', 'Kiro', 'installing'),
        ]}
      />,
    );
    expect(q('[data-install-item="codex"] [data-installing-word]')?.textContent).toBe('84 of 169 MB');
    expect(q('[data-install-item="codex"] [role="progressbar"]')).not.toBeNull();
    expect(q('[data-install-item="kiro"] [data-installing-word]')?.textContent).toBe('Installing');
    expect(q('[data-install-item="kiro"] [role="progressbar"]')).toBeNull();
    expect(view.container.textContent).not.toMatch(/\d+ ?%/);
  });

  it('stand in one column up to six rows and in two above that; a failed row stands first', async () => {
    const some = (count: number): InstallingRow[] =>
      Array.from({ length: count }, (_, at) => row(`k${at}`, `Tool ${at}`, 'waiting'));
    view = await mount(<InstallingView rows={some(6)} />);
    expect(q('[data-installing-columns]')?.getAttribute('data-installing-columns')).toBe('1');
    await view.unmount();
    view = await mount(<InstallingView rows={[...some(6), row('x', 'Last', 'failed', { sentence: 'No.' })]} />);
    expect(q('[data-installing-columns]')?.getAttribute('data-installing-columns')).toBe('2');
    expect(all('[data-install-item]')[0]?.getAttribute('data-install-item')).toBe('x');
  });

  it('a failed row says a short reason, keeps the whole sentence behind "Why", and its buttons stand IN the row', async () => {
    const whole = `Codex could not be installed: ${'x'.repeat(100)}. To do it yourself, run: install codex`;
    const tried: string[] = [];
    view = await mount(
      <InstallingView
        rows={[row('codex', 'Codex', 'failed', { sentence: whole })]}
        onRetry={key => tried.push(`retry:${key}`)}
        onLeave={key => tried.push(`leave:${key}`)}
      />,
    );
    const failed = must(q('[data-install-item="codex"]'), 'the failed row');
    expect(failed.querySelector('[data-install-failed]')?.textContent).toBe('It could not be installed.');
    expect(failed.querySelector('[data-install-whole] p')?.textContent).toBe(whole);
    expect(failed.querySelector('[data-install-whole]')?.hasAttribute('open')).toBe(false);
    const retry = must(failed.querySelector<HTMLElement>('[data-install-retry="codex"]'), 'Try again');
    const leave = must(failed.querySelector<HTMLElement>('[data-install-go-on="codex"]'), 'Go on without');
    expect(retry.textContent).toBe('Try again');
    expect(leave.textContent).toBe('Go on without Codex');
    await interact(() => retry.click());
    await interact(() => leave.click());
    expect(tried).toEqual(['retry:codex', 'leave:codex']);
  });

  it('only a failed row has the two buttons, and a short whole sentence has no "Why"', async () => {
    view = await mount(
      <InstallingView
        rows={[
          row('a', 'A', 'installing'),
          row('b', 'B', 'failed', { sentence: 'B could not be installed: disk full.' }),
        ]}
        onRetry={() => undefined}
        onLeave={() => undefined}
      />,
    );
    expect(all('[data-install-retry]').length).toBe(1);
    expect(q('[data-install-whole]')).toBeNull();
  });

  it('says "Another install runs first." only when asked, and keeps What runs closed at the end', async () => {
    view = await mount(
      <InstallingView
        rows={[row('codex', 'Codex', 'waiting')]}
        waitsForOther
        runs={[{ label: 'Codex', how: 'Download Codex from its pinned release.' }]}
      />,
    );
    expect(q('[data-installing-other]')?.textContent).toBe('Another install runs first.');
    const runs = q('[data-installing-runs]');
    expect(runs?.hasAttribute('open')).toBe(false);
    expect(runs?.textContent).toContain('Download Codex from its pinned release.');
    expect(runs?.previousElementSibling?.getAttribute('data-install-item') ?? 'list').toBe('list');
    await view.unmount();
    view = await mount(<InstallingView rows={[row('codex', 'Codex', 'waiting')]} />);
    expect(q('[data-installing-other]')).toBeNull();
    expect(q('[data-installing-runs]')).toBeNull();
  });
});
