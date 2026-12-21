/**
 * The Replies section on a runtime's page, drawn: two cards for a streaming harness, one plain line for every other, a
 * pick sent as one `runtime.channel` change and the machine read again.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import { RepliesSection } from '../../../../../../app/features/fleet/runtimes/replies-section.tsx';
import { useAccountChanges } from '../../../../../../app/features/fleet/shell/apply-change-panel.tsx';
import type { ChannelView, RuntimeView } from '../../../../../../contract/index.ts';
import { interact, type Mounted, mount, must } from '../../../../support/dom.ts';
import { APPLIED, type Call, CHANGE_ID, READS, RUNTIMES, scripted, stagedFrom } from '../account-support.ts';

const PROPOSE = 'POST /v1/runtimes/proposals';
const APPLY = `POST /v1/runtimes/proposals/${CHANGE_ID}/apply`;

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const CHOICE: ChannelView = {
  asked: 'default',
  resolved: 'protocol',
  replies: { control: 'choice', protocol: 'app-server', defaultsTo: 'protocol', liveRepliesOn: true },
};

const base = (): RuntimeView => {
  const first = RUNTIMES.runtimes[0];
  if (first === undefined) throw new Error('no runtime fixture');
  return first;
};

function Host({
  runtime,
  calls,
  extra,
  reads,
  online = true,
}: {
  readonly runtime: RuntimeView;
  readonly calls: Call[];
  readonly extra: Record<string, unknown>;
  readonly reads: { count: number };
  readonly online?: boolean;
}): ReactNode {
  const [count, setCount] = useState(0);
  reads.count = count;
  const [client] = useState(() => scripted({ ...READS(), [PROPOSE]: stagedFrom, [APPLY]: APPLIED, ...extra }, calls));
  const changes = useAccountChanges({ client });
  return (
    <RepliesSection
      runtime={runtime}
      online={online}
      changes={changes}
      reload={async () => setCount(current => current + 1)}
    />
  );
}

const open = async (channel: ChannelView | undefined, extra: Record<string, unknown> = {}, online = true) => {
  const calls: Call[] = [];
  const reads = { count: 0 };
  const runtime = { ...base(), ...(channel === undefined ? {} : { channel }) } as RuntimeView;
  const view = await mount(<Host runtime={runtime} calls={calls} extra={extra} reads={reads} online={online} />);
  mounted.push(view);
  await settle();
  return { view, calls, reads };
};

const proposed = (calls: readonly Call[]): unknown[] =>
  calls.filter(call => call.route === PROPOSE).map(call => (call.body as { change: unknown }).change);

describe('the Replies section', () => {
  it('draws nothing for a daemon that did not say', async () => {
    const { view } = await open(undefined);
    expect(view.container.textContent).toBe('');
  });

  it('draws one plain line, no cards and no disabled Live, for a harness with nothing to switch', async () => {
    const line = 'Kiro has no live route in Ferretry yet, so it runs normally.';
    const { view } = await open({ asked: 'default', resolved: 'typed', replies: { control: 'line', line } });
    expect(view.container.querySelector('[data-runtime-replies-line]')?.textContent).toBe(line);
    expect(view.container.querySelector('input[type="radio"]')).toBeNull();
    expect(view.container.textContent).not.toContain('Live');
  });

  it('draws Live and Normal with the default marked, and the note under them', async () => {
    const { view } = await open(CHOICE);
    const cards = [...view.container.querySelectorAll('[data-choice]')].map(card => card.textContent);
    expect(cards).toEqual([
      'Live (default)Words appear as the agent writes them (Codex app-server).',
      'NormalThe reply appears when it is finished.',
    ]);
    expect(view.container.querySelector<HTMLInputElement>('[data-choice="protocol"] input')?.checked).toBe(true);
    expect(view.container.querySelector('[data-runtime-replies-note]')?.textContent).toBe(
      'Applies to new agents, and to existing ones when they restart.',
    );
    expect(view.container.querySelector('[data-runtime-replies-settings]')).toBeNull();
  });

  it('shows that a Live runtime resumes conversations on Normal', async () => {
    const why = 'Live for new conversations; a resumed conversation runs Normal.';
    const { view } = await open({ ...CHOICE, why });
    expect(view.container.querySelector('[data-runtime-replies-why]')?.textContent).toBe(why);
  });

  it('shows the condition under the cards when the default is conditional', async () => {
    const { view } = await open({
      ...CHOICE,
      replies: { ...CHOICE.replies, defaultCondition: 'Starts Live only when trusted.' } as ChannelView['replies'],
    });
    expect(view.container.querySelector('[data-runtime-replies-condition]')?.textContent).toBe(
      'Starts Live only when trusted.',
    );
  });

  it('leaves both cards unpicked on a conditional default, and a click on Live from there writes channel: protocol', async () => {
    const { view, calls } = await open({
      ...CHOICE,
      replies: {
        ...CHOICE.replies,
        protocol: 'acp',
        defaultCondition: 'Starts Live only when trusted.',
      } as ChannelView['replies'],
    });
    const checked = [...view.container.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map(
      input => input.checked,
    );
    expect(checked).toEqual([false, false]);
    await interact(() =>
      must(view.container.querySelector<HTMLInputElement>('[data-choice="protocol"] input'), 'Live').click(),
    );
    await settle();
    expect(proposed(calls)).toEqual([{ kind: 'runtime.channel', name: base().name, channel: 'protocol' }]);
  });

  it('says a change reaches new agents only for a harness that fixes its runner at creation', async () => {
    const { view } = await open({
      ...CHOICE,
      replies: { ...CHOICE.replies, newAgentsOnly: true } as ChannelView['replies'],
    });
    expect(view.container.querySelector('[data-runtime-replies-note]')?.textContent).toBe(
      'Applies to new agents only. An existing agent keeps the route it started on.',
    );
  });

  it('sends Normal as typed, and reads the machine again', async () => {
    const { view, calls, reads } = await open(CHOICE);
    await interact(() =>
      must(view.container.querySelector<HTMLInputElement>('[data-choice="typed"] input'), 'Normal').click(),
    );
    await settle();
    expect(proposed(calls)).toEqual([{ kind: 'runtime.channel', name: base().name, channel: 'typed' }]);
    expect(reads.count).toBeGreaterThan(0);
  });

  it('sends the default card as default, so the key is taken out', async () => {
    const { view, calls } = await open({
      ...CHOICE,
      asked: 'typed',
      resolved: 'typed',
    });
    await interact(() =>
      must(view.container.querySelector<HTMLInputElement>('[data-choice="protocol"] input'), 'Live').click(),
    );
    await settle();
    expect(proposed(calls)).toEqual([{ kind: 'runtime.channel', name: base().name, channel: 'default' }]);
  });

  it('holds Live while Live replies is off, says why beside a link to Settings, and still lets Normal stand', async () => {
    const { view } = await open({
      asked: 'default',
      resolved: 'typed',
      replies: { control: 'choice', protocol: 'app-server', defaultsTo: 'typed', liveRepliesOn: false },
    });
    expect(view.container.querySelector<HTMLInputElement>('[data-choice="protocol"] input')?.disabled).toBe(true);
    expect(view.container.querySelector('[data-choice="protocol"]')?.textContent).toContain(
      'Live replies is off for this machine. Turn it on in Settings › General › Plugins.',
    );
    expect(view.container.querySelector<HTMLInputElement>('[data-choice="typed"] input')?.checked).toBe(true);
  });

  it('links the held Live to Settings on a daemon’s own page', async () => {
    window.history.pushState({}, '', '/d/studio/settings');
    try {
      const { view } = await open({
        asked: 'default',
        resolved: 'typed',
        replies: { control: 'choice', protocol: 'app-server', defaultsTo: 'typed', liveRepliesOn: false },
      });
      expect(view.container.querySelector('[data-runtime-replies-settings]')?.textContent).toBe('Open Settings');
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('says the daemon’s reason when what was asked for is not what runs', async () => {
    const { view } = await open({ ...CHOICE, why: 'Codex has no normal route, so it runs on its protocol.' });
    expect(view.container.querySelector('[data-runtime-replies-why]')?.textContent).toBe(
      'Codex has no normal route, so it runs on its protocol.',
    );
  });

  it('says what went wrong, sends nothing further and does not read again when the change is refused', async () => {
    const { view, reads } = await open(CHOICE, {
      [PROPOSE]: () => {
        throw new Error('This device may not change this machine.');
      },
    });
    await interact(() =>
      must(view.container.querySelector<HTMLInputElement>('[data-choice="typed"] input'), 'Normal').click(),
    );
    await settle();
    expect(view.container.querySelector('[data-runtime-replies-failed]')).not.toBeNull();
    expect(reads.count).toBe(0);
  });

  it('is not pickable while the machine is offline', async () => {
    const { view } = await open(CHOICE, {}, false);
    expect(view.container.querySelector<HTMLInputElement>('[data-choice="typed"] input')?.disabled).toBe(true);
  });
});
