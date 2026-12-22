/**
 * `StepHost.say` (contract rule 12): a page puts the question it asks NOW in the frame's heading, with one line and the ferret's pose.
 * What is held here: a page that never says anything keeps the manifest title and a sitting ferret (a waving one on the first page);
 * words replace the heading and `say(null)` gives it back; and saying THE SAME WORDS in a fresh object on every render (the easy way to
 * write it) draws nothing again: without that the frame and the page re-render each other for ever and the step is silently lost.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { StepHost, StepWords } from '@ferretry/kernel/contract';
import { type ReactNode, useEffect } from 'react';
import { FlowPage, type FlowPageProps } from '../../../app/features/setup-flow/page-frame.tsx';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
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

async function draw(page: (host: StepHost) => ReactNode, canBack = true) {
  const props: FlowPageProps = {
    step,
    daemon: 'fy_daemon_a',
    progress: { segments: [{ id: 'fake.ask', label: 'Ask' }], current: 'fake.ask', step: 1, of: 1, pages: true },
    direction: 'forward',
    canBack,
    segment: () => ({}),
    remember: () => undefined,
    onDone: () => undefined,
    onSkip: () => undefined,
    onNotNeeded: () => undefined,
    onNext: () => undefined,
    onBack: () => undefined,
    onLater: () => undefined,
    render: page,
  };
  view = await mount(<FlowPage {...props} />);
  await settle();
  return view.container;
}

const Silent = ({ host }: { readonly host: StepHost }) => {
  useEffect(() => host.ready(), [host]);
  return <p>plain</p>;
};

const title = (c: HTMLElement): string | null | undefined => c.querySelector('h1')?.textContent;
const pose = (c: HTMLElement): string | null | undefined =>
  c.querySelector('.fy-spf__ferret')?.getAttribute('data-pose');

describe('a page that says nothing', () => {
  test('keeps the manifest title and a sitting ferret', async () => {
    const c = await draw(host => <Silent host={host} />);
    expect(title(c)).toBe('Ask');
    expect(c.querySelector('.fy-spf__line')).toBeNull();
    expect(pose(c)).toBe('sit');
  });

  test('on the first page (no Back) the ferret waves', async () => {
    const c = await draw(host => <Silent host={host} />, false);
    expect(pose(c)).toBe('wave');
  });
});

describe('a page that says what it asks', () => {
  const Says = ({ host, words }: { readonly host: StepHost; readonly words: StepWords | null }) => {
    useEffect(() => {
      host.ready();
      host.say?.(words);
    }, [host, words]);
    return <p>page</p>;
  };

  test('its words replace the title, with the line and the pose, and say(null) gives the title back', async () => {
    const seen: { host?: StepHost } = {};
    const words: StepWords = { title: 'Sign in to Codex', line: 'Use your ChatGPT account.', pose: 'worried' };
    const c = await draw(host => {
      seen.host = host;
      return <Says host={host} words={words} />;
    });
    expect(title(c)).toBe('Sign in to Codex');
    expect(c.querySelector('.fy-spf__line')?.textContent).toBe('Use your ChatGPT account.');
    expect(pose(c)).toBe('worried');
    await interact(() => seen.host?.say?.(null));
    expect(title(c)).toBe('Ask');
    expect(c.querySelector('.fy-spf__line')).toBeNull();
    expect(pose(c)).toBe('sit');
  });

  test('the same words in a NEW object on every render draw the frame once, not for ever', async () => {
    let renders = 0;
    const Loud = ({ host }: { readonly host: StepHost }) => {
      renders += 1;
      // A bounded failure: without the comparison this would be an endless loop that hangs the run.
      if (renders > 40) throw new Error('the page and the frame are drawing each other for ever');
      // A new object each render and no dependency list: the shape that looped before the words were compared by content.
      useEffect(() => {
        host.ready();
        host.say?.({ title: 'Same words', line: 'Same line.', pose: 'think' });
      });
      return <p>loud</p>;
    };
    const c = await draw(host => <Loud host={host} />);
    expect(title(c)).toBe('Same words');
    const after = renders;
    await settle();
    expect(renders).toBe(after);
    expect(after).toBeLessThan(6);
  });
});
