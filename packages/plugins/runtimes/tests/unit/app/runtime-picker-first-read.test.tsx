/**
 * A CHAT OPENED WHILE THE MACHINE WAS AWAY GETS ITS MODEL BUTTONS BACK BY ITSELF.
 *
 * The picker reads its ferret once when the page opens. When that read failed (the daemon was restarting, the connection was
 * gone), its sentence stood where the buttons belong until the page was loaded again: no later read took it away.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent } from 'react';
import type { LiveRuntimesClient } from '../../../app/lib/client.ts';
import { createRuntimePicker } from '../../../app/views/runtime-picker.tsx';
import { runtimeCatalog, runtimeView } from './support/picker.ts';

const FERRET_ROUTE = 'GET /v1/ferrets/:ferretId';
const NO_ANSWER = 'The connection to this machine was lost.';

type Answer = 'ok' | 'lost' | 'refused' | 'held';

/** A machine whose answer to the ferret read, and whose event feed, the test turns. */
const machine = (first: Answer, feedLive: boolean, tellsAtOnce = false) => {
  const roster = runtimeCatalog(runtimeView({ wrapper: 'claude-you' }));
  const lives = new Set<(live: boolean) => void>();
  const changes = new Set<(changed: { readonly ferret: string }) => void>();
  const state = { answer: first, live: feedLive, reads: 0 };
  const client = {
    call: async (route: string) => {
      if (route === 'GET /v1/runtimes') return roster;
      if (route !== FERRET_ROUTE) return {};
      state.reads += 1;
      if (state.answer === 'held') return new Promise(() => undefined);
      if (state.answer === 'lost') throw Object.assign(new Error(NO_ANSWER), { status: 503, carrier: true });
      if (state.answer === 'refused') throw Object.assign(new Error('No such ferret.'), { status: 404 });
      return ferretSummary({
        id: 's-1',
        harness: 'claude-code',
        runtime: 'claude-you',
        model: 'claude-sonnet-5',
        state: 'idle',
      });
    },
    subscribe: (_event: unknown, listener: (changed: { readonly ferret: string }) => void) => {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    feed: {
      isLive: () => state.live,
      subscribeLive: (listener: (live: boolean) => void) => {
        lives.add(listener);
        if (tellsAtOnce) queueMicrotask(() => listener(state.live));
        return () => lives.delete(listener);
      },
    },
  } as unknown as LiveRuntimesClient;
  return {
    client,
    state,
    turnFeed: (live: boolean) => {
      state.live = live;
      for (const listener of [...lives]) listener(live);
    },
    ferretChanged: (ferret: string) => {
      for (const listener of [...changes]) listener({ ferret });
    },
    listening: () => lives.size,
  };
};

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NEVER = [60_000];

const open = async (client: LiveRuntimesClient, waits: readonly number[]): Promise<HTMLElement> => {
  const Picker = createRuntimePicker(client, waits) as unknown as FunctionComponent<PanelProps>;
  mounted = await mount(createElement(Picker, { subject: 's-1' } as PanelProps));
  return mounted.container;
};

const sentenceOf = (root: HTMLElement): string | undefined =>
  root.querySelector('[role="alert"]')?.textContent ?? undefined;
const buttonsOf = (root: HTMLElement): number => root.querySelectorAll('[data-runtime-chip]').length;

const failed = (root: HTMLElement, sentence: string): Promise<void> =>
  settleUntil(
    () => sentenceOf(root) === sentence,
    () => `the failed read said its sentence; drew: ${root.textContent ?? ''}`,
    interact,
  );
const drawn = (root: HTMLElement): Promise<void> =>
  settleUntil(
    () => buttonsOf(root) === 3 && sentenceOf(root) === undefined,
    () => `the three buttons and no sentence; drew: ${root.textContent ?? ''}`,
    interact,
  );
const settle = (): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setTimeout(resolve, 1));
  });

describe('the model buttons of a chat opened while the machine was away', () => {
  it('come back when the connection does, without loading the page again', async () => {
    const away = machine('lost', false);
    const root = await open(away.client, NEVER);
    await failed(root, NO_ANSWER);
    expect(buttonsOf(root)).toBe(0);

    away.state.answer = 'ok';
    await interact(() => away.turnFeed(true));
    await drawn(root);
    expect(away.state.reads).toBe(2);
  });

  it('are not asked for while the feed is down: its return is told, and each ask would cost a dial', async () => {
    const away = machine('lost', false);
    const root = await open(away.client, [1]);
    await failed(root, NO_ANSWER);
    await settle();
    await interact(() => away.turnFeed(false));
    await settle();
    expect(away.state.reads).toBe(1);
    expect(sentenceOf(root)).toBe(NO_ANSWER);
  });

  it('come back after a wait when only this one read was lost and the feed stayed live', async () => {
    const live = machine('lost', true);
    const root = await open(live.client, [1]);
    await failed(root, NO_ANSWER);
    live.state.answer = 'ok';
    await drawn(root);
  });

  it('wait longer after each ask that got no answer', async () => {
    const live = machine('lost', true);
    const root = await open(live.client, [1, 60_000]);
    await failed(root, NO_ANSWER);
    await settleUntil(
      () => live.state.reads === 2,
      () => `a second ask after the first wait; asked ${live.state.reads} times`,
      interact,
    );
    await settle();
    expect(live.state.reads).toBe(2);
    expect(sentenceOf(root)).toBe(NO_ANSWER);
  });

  it('come back when the daemon says this ferret changed, and only this one', async () => {
    const live = machine('lost', true);
    const root = await open(live.client, NEVER);
    await failed(root, NO_ANSWER);
    live.state.answer = 'ok';
    await interact(() => live.ferretChanged('s-2'));
    await settle();
    expect(sentenceOf(root)).toBe(NO_ANSWER);
    await interact(() => live.ferretChanged('s-1'));
    await drawn(root);
  });

  it('are not asked for on a clock after the daemon itself said no', async () => {
    const live = machine('refused', true);
    const root = await open(live.client, [1]);
    await failed(root, 'No such ferret.');
    await settle();
    expect(live.state.reads).toBe(1);
  });

  it('are asked for once at a time, and the sentence stays until that ask is answered', async () => {
    const away = machine('lost', false);
    const root = await open(away.client, NEVER);
    await failed(root, NO_ANSWER);
    away.state.answer = 'held';
    await interact(() => away.turnFeed(true));
    await interact(() => away.turnFeed(false));
    await interact(() => away.turnFeed(true));
    await settle();
    expect(away.state.reads).toBe(2);
    expect(sentenceOf(root)).toBe(NO_ANSWER);
  });

  it('are not asked for in a loop where a new listener is told the feed is live at once, as in a plugin frame', async () => {
    for (const answer of ['lost', 'refused'] as const) {
      const framed = machine(answer, true, true);
      const root = await open(framed.client, NEVER);
      await failed(root, answer === 'lost' ? NO_ANSWER : 'No such ferret.');
      await settle();
      expect(framed.state.reads).toBe(1);
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('leave nothing behind when the chat is closed', async () => {
    const live = machine('lost', true);
    await failed(await open(live.client, [5]), NO_ANSWER);
    expect(live.listening()).toBe(1);
    const reads = live.state.reads;
    await mounted?.unmount();
    mounted = null;
    await settle();
    expect(live.listening()).toBe(0);
    expect(live.state.reads).toBe(reads);
  });
});
