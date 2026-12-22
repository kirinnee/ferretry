import { describe, expect, test } from 'bun:test';
import type { FerretHarness, FerretsApi, HarnessDeliveryFailure } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { err, ok } from '@ferretry/std';
import type { ClaudeChannel } from '../../../contract/index.ts';
import { CHANNEL_CLAIM_POLL_MS, CHANNEL_CLAIM_WAIT_MS, createTailDelivery } from '../../../daemon/tail-delivery.ts';

const FERRET = ferretId('f1');
const request = (channel: 'mcp-channel' | 'typed' | 'acp', text = 'hello oak') => ({
  ferretId: FERRET,
  sendId: 's1',
  n: 1,
  channel,
  text,
});

/** A channel whose server is listening (or not), claims after `claimAfter` looks, and says what a withdrawal found. */
function channel(
  options: { connected?: boolean; claimAfter?: number; late?: 'withdrawn' | 'claimed' | 'not-held' } = {},
) {
  const pushed: { ferret: string; message: { sendId: string; text: string; from?: string } }[] = [];
  const withdrawn: string[] = [];
  let looks = 0;
  const claude: Pick<ClaudeChannel, 'connected' | 'push' | 'claimedAt' | 'withdraw'> = {
    connected: () => options.connected !== false,
    push: (ferret, message) => void pushed.push({ ferret, message }),
    claimedAt: () => {
      looks += 1;
      return options.claimAfter !== undefined && looks > options.claimAfter ? 1_000 : undefined;
    },
    withdraw: (_ferret, sendId) => {
      withdrawn.push(sendId);
      return options.late ?? 'withdrawn';
    },
  };
  return { claude, pushed, withdrawn };
}

/** A terminal that answers what it is told to, and records the lane it ran on. */
function terminal(answer: () => ReturnType<FerretHarness['deliver']> | Promise<never>, lane?: { held: string[] }) {
  const typed: string[] = [];
  const ferrets: Pick<FerretsApi, 'harness' | 'exclusive'> = {
    harness: async () =>
      ({
        deliver: async ({ text }: { text: string }) => {
          typed.push(text);
          return await answer();
        },
        observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false }),
      }) as unknown as FerretHarness,
    ...(lane === undefined
      ? {}
      : {
          exclusive: async (id: string, work: () => Promise<unknown>) => {
            lane.held.push(id);
            return (await work()) as never;
          },
        }),
  };
  return { ferrets, typed };
}
const noSleep = async (): Promise<void> => undefined;
const failure = (value: HarnessDeliveryFailure) => Promise.resolve(err(value));

describe('the tail send over the channel the daemon already has', () => {
  test('a sender whose immutable policy requires typing never pushes through the channel', async () => {
    const { claude, pushed } = channel({ claimAfter: 0 });
    const delivery = createTailDelivery({
      ferrets: terminal(() => failure({ refused: 'no_pane' })).ferrets,
      claude,
      sleep: noSleep,
      context: async () => ({ sender: 'human', channel: false }),
    });
    expect((await delivery.deliver(request('mcp-channel'))).result).toBe('refused');
    expect(pushed).toHaveLength(0);
  });

  test('the immutable send context supplies the channel sender name', async () => {
    const { claude, pushed } = channel({ claimAfter: 0 });
    const delivery = createTailDelivery({
      ferrets: terminal(() => failure({ refused: 'no_pane' })).ferrets,
      claude,
      sleep: noSleep,
      context: async (ferret, sendId) => {
        expect([ferret, sendId]).toEqual([FERRET, 's1']);
        return { sender: 'agent', from: 'Invented Sender' };
      },
    });
    expect(await delivery.deliver(request('mcp-channel'))).toEqual({ result: 'acked', key: 's1' });
    expect(pushed[0]?.message.from).toBe('Invented Sender');
  });

  for (const sender of ['human', 'agent', 'daemon'] as const)
    test(`typing holds use the immutable sender identity: ${sender}`, async () => {
      let typed = 0;
      const ferrets = {
        harness: async () => ({
          observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false, typing: true }),
          deliver: async ({ beforeWrite }: { beforeWrite?: () => Promise<void> }) => {
            await beforeWrite?.();
            typed += 1;
            return ok('submitted');
          },
        }),
      } as unknown as Pick<FerretsApi, 'harness' | 'exclusive'>;
      const delivery = createTailDelivery({ ferrets, sleep: noSleep, context: async () => ({ sender }) });
      expect((await delivery.deliver(request('typed'))).result).toBe(sender === 'human' ? 'acked' : 'refused');
      expect(typed).toBe(sender === 'human' ? 1 : 0);
    });

  test('a push the server claims is acked, and is never taken back', async () => {
    const { claude, pushed, withdrawn } = channel({ claimAfter: 2 });
    const delivery = createTailDelivery({
      ferrets: terminal(() => failure({ refused: 'no_pane' })).ferrets,
      claude,
      sleep: noSleep,
    });
    expect(await delivery.deliver(request('mcp-channel'))).toEqual({ result: 'acked', key: 's1' });
    expect(pushed).toEqual([{ ferret: FERRET, message: { sendId: 's1', text: 'hello oak' } }]);
    expect(withdrawn).toEqual([]);
  });

  test('a server that is not listening, or no channel at all, is refused before anything is pushed', async () => {
    const off = channel({ connected: false });
    const ferrets = terminal(() => failure({ refused: 'no_pane' })).ferrets;
    expect(
      await createTailDelivery({ ferrets, claude: off.claude, sleep: noSleep }).deliver(request('mcp-channel')),
    ).toEqual({
      result: 'refused',
      reason: "the ferret's channel is not listening",
    });
    expect(off.pushed).toEqual([]);
    expect(await createTailDelivery({ ferrets, sleep: noSleep }).deliver(request('mcp-channel'))).toMatchObject({
      result: 'refused',
    });
  });

  test('a push nobody claims is withdrawn after the wait and refused, so the ledger may type it', async () => {
    const { claude, withdrawn } = channel();
    const slept: number[] = [];
    const delivery = createTailDelivery({
      ferrets: terminal(() => failure({ refused: 'no_pane' })).ferrets,
      claude,
      sleep: async ms => void slept.push(ms),
    });
    expect(await delivery.deliver(request('mcp-channel'))).toMatchObject({ result: 'refused' });
    expect(withdrawn).toEqual(['s1']);
    expect(slept).toHaveLength(CHANNEL_CLAIM_WAIT_MS / CHANNEL_CLAIM_POLL_MS);
  });

  test('a claim that lands as the message is taken back wins: acked, never typed again', async () => {
    const { claude } = channel({ late: 'claimed' });
    const delivery = createTailDelivery({
      ferrets: terminal(() => failure({ refused: 'no_pane' })).ferrets,
      claude,
      sleep: noSleep,
      claimWaitMs: 200,
    });
    expect(await delivery.deliver(request('mcp-channel'))).toEqual({ result: 'acked', key: 's1' });
  });

  test('a message the outbox no longer holds is UNKNOWN, never refused: a receipt or a forgotten ferret may have ended its claim after it was written', async () => {
    const { claude } = channel({ late: 'not-held' });
    const delivery = createTailDelivery({
      ferrets: terminal(() => failure({ refused: 'no_pane' })).ferrets,
      claude,
      sleep: noSleep,
      claimWaitMs: 200,
    });
    expect(await delivery.deliver(request('mcp-channel'))).toEqual({
      result: 'unknown',
      key: 's1',
      reason: 'the channel no longer holds the message, so what became of it is not known',
    });
  });

  test('a claim seen on the last look, after the waiting, is acked and nothing is withdrawn', async () => {
    const { claude, withdrawn } = channel({ claimAfter: 2 });
    const delivery = createTailDelivery({
      ferrets: terminal(() => failure({ refused: 'no_pane' })).ferrets,
      claude,
      sleep: noSleep,
      claimWaitMs: 200,
    });
    expect(await delivery.deliver(request('mcp-channel'))).toEqual({ result: 'acked', key: 's1' });
    expect(withdrawn).toEqual([]);
  });
});

describe('the tail send over the terminal the daemon already types through', () => {
  test('typed words are acked with no key, on the ferret lane', async () => {
    const lane = { held: [] as string[] };
    const { ferrets, typed } = terminal(() => Promise.resolve(ok({} as never)), lane);
    expect(await createTailDelivery({ ferrets, sleep: noSleep }).deliver(request('typed'))).toEqual({
      result: 'acked',
    });
    expect(typed).toEqual(['hello oak']);
    expect(lane.held).toEqual([FERRET]);
  });

  test('without a lane on this Ferrets the words are still typed', async () => {
    const { ferrets, typed } = terminal(() => Promise.resolve(ok({} as never)));
    expect(await createTailDelivery({ ferrets, sleep: noSleep }).deliver(request('typed'))).toEqual({
      result: 'acked',
    });
    expect(typed).toEqual(['hello oak']);
  });

  test.each([
    ['a busy pane', { refused: 'not_ready', why: 'busy' } as HarnessDeliveryFailure],
    ['no pane', { refused: 'no_pane' } as HarnessDeliveryFailure],
    ['a composer that cannot be read', { refused: 'composer_unreadable' } as HarnessDeliveryFailure],
  ])('%s typed nothing, so it is refused', async (_name, value) => {
    const { ferrets } = terminal(() => failure(value));
    expect(await createTailDelivery({ ferrets, sleep: noSleep }).deliver(request('typed'))).toMatchObject({
      result: 'refused',
    });
  });

  test('typed and not proven, and a failure nobody could classify, are unknown: never refused, never typed again', async () => {
    const unconfirmed = terminal(() => failure({ unconfirmed: true, stranded: false } as HarnessDeliveryFailure));
    expect(
      await createTailDelivery({ ferrets: unconfirmed.ferrets, sleep: noSleep }).deliver(request('typed')),
    ).toMatchObject({
      result: 'unknown',
    });
    const broke = terminal(() => Promise.reject(new Error('the runner fell over')));
    expect(
      await createTailDelivery({ ferrets: broke.ferrets, sleep: noSleep }).deliver(request('typed')),
    ).toMatchObject({
      result: 'unknown',
    });
  });

  test('a ferret with no terminal, or a Ferrets with no harness seam, typed nothing: refused', async () => {
    const gone: Pick<FerretsApi, 'harness'> = { harness: async () => undefined };
    expect(await createTailDelivery({ ferrets: gone, sleep: noSleep }).deliver(request('typed'))).toMatchObject({
      result: 'refused',
    });
    expect(await createTailDelivery({ ferrets: {}, sleep: noSleep }).deliver(request('typed'))).toMatchObject({
      result: 'refused',
    });
  });

  test('a lane that fails before the words were typed refuses, and a failure of any other kind after is unknown', async () => {
    const ferrets: Pick<FerretsApi, 'harness' | 'exclusive'> = {
      harness: async () => undefined,
      exclusive: async () => {
        throw new Error('the lane is closed');
      },
    };
    expect(await createTailDelivery({ ferrets, sleep: noSleep }).deliver(request('typed'))).toEqual({
      result: 'refused',
      reason: 'the lane is closed',
    });
    const odd = terminal(() => Promise.resolve(ok({} as never)));
    const throwing: Pick<FerretsApi, 'harness' | 'exclusive'> = {
      ...odd.ferrets,
      exclusive: async (_id, work) => {
        await work();
        throw 'not even an error';
      },
    };
    expect(await createTailDelivery({ ferrets: throwing, sleep: noSleep }).deliver(request('typed'))).toEqual({
      result: 'unknown',
      reason: 'not even an error',
    });
  });

  test('a channel this daemon does not have is refused', async () => {
    const { ferrets } = terminal(() => failure({ refused: 'no_pane' }));
    expect(await createTailDelivery({ ferrets, sleep: noSleep }).deliver(request('acp'))).toEqual({
      result: 'refused',
      reason: 'this daemon has no acp channel for the Tail host',
    });
  });
});
