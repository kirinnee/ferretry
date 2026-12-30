/** The read behind the two cards: how often it asks at rest, on an event, after a failed read and on a hidden page. */
import { ensureDom, installManualClock, interact, mount } from '@ferretry/app/testing';
import { expect, test } from 'bun:test';
import type { ClaudeCodeClient } from '../../../app/lib/client.ts';
import { useStoppedOn } from '../../../app/views/use-stopped-on.ts';

const FERRET = 'mvuc7tsf-0c3d50df';

/** The daemon's event feed, driven by hand. */
const eventFeed = () => {
  let live = true;
  const heard = new Set<(live: boolean) => void>();
  return {
    feed: {
      isLive: () => live,
      tellsAll: () => true,
      subscribeLive: (listener: (live: boolean) => void) => {
        heard.add(listener);
        return () => heard.delete(listener);
      },
    },
    turn: (on: boolean) => {
      live = on;
      for (const listener of heard) listener(on);
    },
  };
};

const show = async (visible: boolean): Promise<void> => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: visible ? 'visible' : 'hidden' });
  Object.defineProperty(document, 'hidden', { configurable: true, value: !visible });
  await interact(() => document.dispatchEvent(new Event('visibilitychange')));
};

ensureDom();

test('a ferret on another computer, or one whose place is not known, is asked at the old pace', async () => {
  for (const about of [{ name: 'Tal', machine: 'worker-1' }, new Error('not now')]) {
    const clock = installManualClock();
    try {
      let reads = 0;
      const client = {
        call: async (route: string) => {
          if (route === 'GET /v1/ferrets/:ferretId/prompt') {
            reads += 1;
            return { turnState: 'your-turn' };
          }
          if (about instanceof Error) throw about;
          return about;
        },
        subscribe: () => () => undefined,
        feed: eventFeed().feed,
      } as unknown as ClaudeCodeClient;
      function Shown() {
        useStoppedOn(client, FERRET);
        return null;
      }
      await show(true);
      const view = await mount(<Shown />);
      const before = reads;
      for (let gone = 0; gone < 120; gone += 10) {
        await interact(() => clock.advance(10_000));
        await interact(async () => {
          for (let turnOf = 0; turnOf < 20; turnOf += 1) await Promise.resolve();
        });
      }
      expect(reads - before).toBe(12);
      await view.unmount();
    } finally {
      clock.restore();
    }
  }
});

test('asks once a minute at rest, at once on an event, at its old pace after a failure, and never while hidden', async () => {
  const clock = installManualClock();
  try {
    const { feed, turn } = eventFeed();
    let heard: (change: { ferret: string }) => void = () => undefined;
    let reads = 0;
    let answer: unknown = { turnState: 'your-turn' };
    const client = {
      call: async (route: string) => {
        if (route !== 'GET /v1/ferrets/:ferretId/prompt') return { name: 'Tal' };
        reads += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      },
      subscribe: (_event: unknown, listener: typeof heard) => {
        heard = listener;
        return () => undefined;
      },
      feed,
    } as unknown as ClaudeCodeClient;
    function Shown() {
      const { stoppedOn } = useStoppedOn(client, FERRET);
      return <output>{String(stoppedOn.needsInput)}</output>;
    }
    const flush = async () =>
      await interact(async () => {
        for (let turnOf = 0; turnOf < 20; turnOf += 1) await Promise.resolve();
      });
    const over = async (seconds: number): Promise<number> => {
      const before = reads;
      for (let gone = 0; gone < seconds; gone += 2) {
        await interact(() => clock.advance(2_000));
        await flush();
      }
      return reads - before;
    };
    await show(true);
    const view = await mount(<Shown />);
    await flush();
    await over(40);
    expect(await over(120)).toBe(2);

    // A question appears: the daemon says so, the card is there at once, and the quick beat follows the pane.
    answer = { turnState: 'needs-input' };
    await interact(() => heard({ ferret: FERRET }));
    await flush();
    expect(view.container.textContent).toBe('true');
    expect(await over(20)).toBe(10);
    await over(20);
    // With a card on show the read never falls behind by more than 15 s (the beat is 2 s, so 16).
    expect(await over(128)).toBe(8);

    // A read that fails proves nothing: the beat keeps its pace.
    answer = new Error('the line went');
    await interact(() => heard({ ferret: FERRET }));
    await over(60);
    expect(await over(60)).toBe(6);

    answer = { turnState: 'your-turn' };
    await show(false);
    expect(await over(600)).toBe(0);
    const before = reads;
    await show(true);
    await flush();
    expect(reads - before).toBe(1);
    await interact(() => turn(true));
    await flush();
    expect(reads - before).toBe(2);
    await view.unmount();
  } finally {
    await show(true);
    clock.restore();
  }
});
