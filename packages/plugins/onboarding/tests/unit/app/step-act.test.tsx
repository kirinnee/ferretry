/**
 * `StepHost.act` (onboarding O3, contract rule 10): a page whose own act IS the answer hands it to the footer. The footer then holds
 * that act as its ONE primary in place of Next (with the page's one quiet action beside it), Back stays in the bar and "Skip for now"
 * under the primary (a page with a quiet action of its own draws no second skip), and giving the act back (`act(null)`) returns the footer to Next.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { StepHost } from '@ferretry/kernel/contract';
import { type ReactNode, useEffect } from 'react';
import { FlowPage, type FlowPageProps } from '../../../app/features/setup-flow/page-frame.tsx';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const step: FlowPageProps['step'] = {
  key: 'fake.ask',
  plugin: 'fake',
  id: 'ask',
  title: 'Ask',
  phase: 'client',
  order: 1,
  appliesTo: [],
  onlyOn: [],
  stepHost: true,
};

interface Seen {
  readonly pressed: string[];
  host?: StepHost;
}

async function draw(seen: Seen, page: (host: StepHost) => ReactNode) {
  const props: FlowPageProps = {
    step,
    daemon: 'fy_daemon_a',
    progress: {
      segments: [
        { id: 'fake.one', label: 'One' },
        { id: 'fake.ask', label: 'Ask' },
        { id: 'fake.three', label: 'Three' },
      ],
      current: 'fake.ask',
      step: 2,
      of: 3,
      pages: true,
      nextLabel: 'Three',
    },
    direction: 'forward',
    canBack: true,
    segment: () => ({}),
    remember: () => undefined,
    onDone: () => void seen.pressed.push('done'),
    onSkip: () => undefined,
    onNotNeeded: () => undefined,
    onNext: () => void seen.pressed.push('next'),
    onBack: () => void seen.pressed.push('back'),
    onLater: () => void seen.pressed.push('later'),
    render: host => {
      seen.host = host;
      return page(host);
    },
  };
  view = await mount(<FlowPage {...props} />);
  await settle();
  return view.container;
}

const ActPage = ({ host, withQuiet }: { readonly host: StepHost; readonly withQuiet: boolean }) => {
  useEffect(() => {
    host.ready();
    host.act?.({
      label: 'Add a passkey',
      onClick: () => host.done(),
      ...(withQuiet ? { quiet: { label: 'Not now', onClick: () => host.next() } } : {}),
    });
    return () => host.act?.(null);
  }, [host, withQuiet]);
  return <p data-page-words="">Why a passkey</p>;
};

const PlainPage = ({ host }: { readonly host: StepHost }) => {
  useEffect(() => host.ready(), [host]);
  return <p>plain</p>;
};

describe('a page act is the footer primary', () => {
  test('replaces Next: one primary in the action row, the act and its quiet action, no Next', async () => {
    const seen: Seen = { pressed: [] };
    const c = await draw(seen, host => <ActPage host={host} withQuiet />);
    const row = [...c.querySelectorAll('.fy-spf__actions button')].map(button => button.textContent);
    expect(row).toEqual(['Not now', 'Add a passkey']);
    expect(c.querySelectorAll('.fy-spf__actions [data-variant="primary"]')).toHaveLength(1);
    expect(c.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
    expect(c.querySelector('.fy-spf__body button')).toBeNull();
    await interact(() => must(c.querySelector<HTMLElement>('[data-step-next]'), 'the primary').click());
    expect(seen.pressed).toEqual(['done']);
    await interact(() => must(c.querySelector<HTMLElement>('[data-step-quiet]'), 'the quiet action').click());
    expect(seen.pressed).toEqual(['done', 'next']);
  });

  test('Back is the bar’s and Skip for now the footer’s, whatever the act', async () => {
    const seen: Seen = { pressed: [] };
    const c = await draw(seen, host => <ActPage host={host} withQuiet={false} />);
    expect(c.querySelectorAll('[data-step-back]')).toHaveLength(1);
    expect(must(c.querySelector('[data-step-back]'), 'back').closest('[data-step-progress]')).not.toBeNull();
    expect(c.querySelectorAll('[data-step-later]')).toHaveLength(1);
    expect(c.querySelectorAll('.fy-spf__actions [data-step-later]')).toHaveLength(1);
    expect(c.querySelector('[data-step-progress] [data-step-later]')).toBeNull();
    expect(c.querySelector('.fy-spf__actions [data-step-back]')).toBeNull();
    expect(c.querySelector('[data-step-later-means]')?.textContent).toBe('You can do this later in Settings.');
    await interact(() => must(c.querySelector<HTMLElement>('[data-step-back]'), 'back').click());
    await interact(() => must(c.querySelector<HTMLElement>('[data-step-later]'), 'later').click());
    expect(seen.pressed).toEqual(['back', 'later']);
    expect(c.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext')).toBe(
      'Step 2 of 3 · Ask — next: Three',
    );
  });

  test('a page with its own quiet answer draws no second skip', async () => {
    const seen: Seen = { pressed: [] };
    const c = await draw(seen, host => <ActPage host={host} withQuiet />);
    expect(c.querySelector('[data-step-later]')).toBeNull();
    expect(c.querySelector('[data-step-later-means]')).toBeNull();
  });

  test('a page with no act keeps Next as the one primary', async () => {
    const seen: Seen = { pressed: [] };
    const c = await draw(seen, host => <PlainPage host={host} />);
    expect([...c.querySelectorAll('.fy-spf__actions button')].map(button => button.textContent)).toEqual([
      'Skip for now',
      'Next',
    ]);
    expect(c.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
  });

  test('act(null) gives the footer back to Next', async () => {
    const seen: Seen = { pressed: [] };
    const c = await draw(seen, host => <ActPage host={host} withQuiet={false} />);
    expect([...c.querySelectorAll('.fy-spf__actions button')].map(button => button.textContent)).toEqual([
      'Skip for now',
      'Add a passkey',
    ]);
    await interact(() => seen.host?.act?.(null));
    expect([...c.querySelectorAll('.fy-spf__actions button')].map(button => button.textContent)).toEqual([
      'Skip for now',
      'Next',
    ]);
  });

  test('a busy act keeps its place, locks the footer and says what it is doing', async () => {
    const seen: Seen = { pressed: [] };
    const c = await draw(seen, host => <ActPage host={host} withQuiet />);
    await interact(() =>
      seen.host?.act?.({
        label: 'Add a passkey',
        busy: true,
        busyLabel: 'Waiting for your device…',
        onClick: () => undefined,
        quiet: { label: 'Not now', disabled: true, onClick: () => undefined },
      }),
    );
    const primary = must(c.querySelector<HTMLButtonElement>('[data-step-next]'), 'the primary');
    expect(primary.textContent).toContain('Waiting for your device…');
    expect(primary.disabled).toBe(true);
    expect(must(c.querySelector<HTMLButtonElement>('[data-step-quiet]'), 'quiet').disabled).toBe(true);
  });
});
