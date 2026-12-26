/**
 * THE CHAT CHOOSER'S "Runs on <name>" FOLLOWS THE MACHINE (cause 4): the name is read once per ferret, and again, in the background,
 * when the machine says its runtimes or logins moved. An answer counts when it LANDS WELL: an event read that answers before the
 * (slow) first read is not overwritten by it, and one that fails does not throw the first away. Every name is invented.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent } from 'react';
import type { LiveRuntimesClient } from '../../../app/lib/client.ts';
import { createRuntimePicker } from '../../../app/views/runtime-picker.tsx';
import { RuntimesChanged } from '../../../contract/index.ts';
import { runtimeCatalog, runtimeView } from './support/picker.ts';

/** A machine whose FIRST roster read is held; later ones answer `later` (a roster, or an Error to fail). */
const machine = (later: () => unknown) => {
  let release: () => void = () => undefined;
  const open = new Promise<void>(resolve => (release = resolve));
  let asked = 0;
  const heard = new Map<string, Set<(payload: unknown) => void>>();
  const client = {
    call: async (route: string) => {
      if (route === 'GET /v1/ferrets/:ferretId')
        return ferretSummary({
          id: 's-1',
          harness: 'claude-code',
          runtime: 'claude-you',
          model: 'claude-sonnet-5',
          state: 'idle',
        });
      if (route === 'GET /v1/runtimes') {
        asked += 1;
        if (asked === 1) {
          await open;
          // The OLDER roster: the runtime this ferret runs on is not in it (yet).
          return runtimeCatalog(runtimeView({ wrapper: 'claude-other' }));
        }
        const answer = later();
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return {};
    },
    subscribe: (event: { readonly name: string }, listener: (payload: unknown) => void) => {
      const set = heard.get(event.name) ?? new Set();
      set.add(listener);
      heard.set(event.name, set);
      return () => set.delete(listener);
    },
  } as unknown as LiveRuntimesClient;
  return {
    client,
    asked: () => asked,
    moved: () =>
      interact(async () => {
        for (const listener of [...(heard.get(RuntimesChanged.name) ?? [])])
          listener({ runtimes: ['claude-you'], profiles: [], modelSets: [] });
      }),
    releaseFirst: () =>
      interact(async () => {
        release();
        await new Promise(resolve => setTimeout(resolve, 10));
      }),
  };
};

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const draw = async (client: LiveRuntimesClient): Promise<HTMLElement> => {
  const Picker = createRuntimePicker(client) as unknown as FunctionComponent<PanelProps>;
  mounted = await mount(createElement(Picker, { subject: 's-1' } as PanelProps));
  const root = mounted.container;
  await settleUntil(() => root.querySelector('[data-runtime-picker]') !== null, 'the picker drew its chip', interact);
  return root;
};

const runsOn = async (root: HTMLElement): Promise<string | undefined> => {
  await interact(() => must(root.querySelector<HTMLElement>('[data-runtime-chip="model"]'), 'the chip').click());
  await settleUntil(
    () => document.querySelector('[data-runtime-popover] [data-runtime-runs-on]') != null,
    'the popover said where it runs',
    interact,
  );
  return document.querySelector('[data-runtime-popover] [data-runtime-runs-on]')?.textContent ?? undefined;
};

describe('the chat chooser follows the machine while its first roster read is on its way', () => {
  it('the event read answers FIRST: its name stands, the older first roster never lands over it (red before: "is not on this machine")', async () => {
    const run = machine(() => runtimeCatalog(runtimeView({ wrapper: 'claude-you' })));
    const root = await draw(run.client);
    await settleUntil(() => run.asked() === 1, 'the first roster read is asked', interact);
    await interact(async () => new Promise(resolve => setTimeout(resolve, 10)));
    await run.moved();
    await settleUntil(() => run.asked() === 2, 'the event read is asked', interact);
    await interact(async () => new Promise(resolve => setTimeout(resolve, 10)));
    await run.releaseFirst();
    expect(await runsOn(root)).toBe('Runs on Claude');
  });

  it('the event read FAILS: the first roster still draws its name', async () => {
    const run = machine(() => new Error('relay dropped'));
    const root = await draw(run.client);
    await settleUntil(() => run.asked() === 1, 'the first roster read is asked', interact);
    await interact(async () => new Promise(resolve => setTimeout(resolve, 10)));
    await run.moved();
    await settleUntil(() => run.asked() === 2, 'the event read is asked', interact);
    await run.releaseFirst();
    // The first (older) roster does not have the runtime: it says so, and the failed event read changed nothing.
    expect(await runsOn(root)).toContain('is not on this machine any more');
  });
});
