import { afterEach, describe, expect, it } from 'bun:test';
import { forgetPageLines, pageSays } from '@ferretry/app/testing';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { InstantSchema } from '@ferretry/std';
import type { FerretPackPatchResult } from '../../../../../contract/index.ts';
import type { PacksClient } from '../../../../../app/lib/client.ts';
import { type Mounted, mount, must } from '../../../support/dom.ts';
import { click, waitFor } from '../../../support/learning-dom.ts';
import { mockUi } from '../../../support/ui-doubles.tsx';

mockUi();
const { PackSwitchRow, usePackFerretSwitch } = await import('../../../../../app/features/pack/pack-ferret-switch.tsx');

interface Call {
  readonly key: string;
  readonly init: unknown;
}

const answer = (enabled: boolean): FerretPackPatchResult => ({
  ferret: {
    id: FerretIdSchema.parse('hadi-1'),
    name: 'hadi',
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    folder: '/work',
    state: 'working',
    createdAt: InstantSchema.parse('2026-10-20T00:00:00.000Z'),
    stateAt: InstantSchema.parse('2026-10-20T00:00:01.000Z'),
  },
  restartRequired: true,
  note: `Pack mode is ${enabled ? 'on' : 'off'}. This ferret is running, so it takes effect when the ferret restarts.`,
});

const READ = 'GET /v1/ferrets/:ferretId/pack/switch';

/** A machine that holds one ferret's switch: `calls` are the presses it got, `state.reads` how often it was asked how it stands. */
function fakeDaemon(enabled = true) {
  const calls: Call[] = [];
  const refusals: unknown[] = [];
  const state = { enabled, reads: 0, readable: true, held: undefined as Promise<void> | undefined };
  const client = {
    call: async (key: string, init?: { body?: { enabled: boolean } }) => {
      if (key === READ) {
        state.reads += 1;
        await state.held;
        if (!state.readable) throw new Error('no answer');
        return { enabled: state.enabled };
      }
      calls.push({ key, init });
      const refusal = refusals.shift();
      if (refusal !== undefined) throw refusal;
      state.enabled = init?.body?.enabled ?? true;
      return answer(state.enabled);
    },
  } as unknown as PacksClient;
  return { calls, refusals, state, client };
}

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetPageLines();
});

function Page({ client }: { readonly client: PacksClient }) {
  const control = usePackFerretSwitch({ client });
  return <PackSwitchRow ferretId="hadi-1" control={control} />;
}

const toggle = (root: HTMLElement) =>
  must(root.querySelector<HTMLInputElement>('[data-pack-ferret-switch] input'), 'the switch');
const known = (root: HTMLElement) => waitFor(() => !toggle(root).disabled, 'the switch to be known');

describe('Pack mode on one ferret', () => {
  it('shows how the switch stands on the machine, and neither on nor off before that is known', async () => {
    const daemon = fakeDaemon(false);
    mounted = await mount(<Page client={daemon.client} />);
    const root = mounted.container;
    await known(root);
    expect([toggle(root).checked, root.textContent]).toEqual([false, 'Pack modeOff · next launch']);
    await mounted.unmount();

    const silent = fakeDaemon();
    silent.state.readable = false;
    mounted = await mount(<Page client={silent.client} />);
    await waitFor(() => silent.state.reads === 1, 'the read');
    await waitFor(() => mounted?.container.querySelector('button') !== null, 'the way to look again');
    expect([toggle(mounted.container).disabled, mounted.container.textContent]).toEqual([
      true,
      'Pack modeCould not read itTry again',
    ]);
    // While it reads the button stays and says that it works; a look that fails again frees it.
    const held = Promise.withResolvers<void>();
    silent.state.held = held.promise;
    await click(must(mounted.container.querySelector('button'), 'Try again'));
    expect(mounted.container.querySelector('button')?.getAttribute('aria-busy')).toBe('true');
    held.resolve();
    await waitFor(() => mounted?.container.querySelector('button')?.getAttribute('aria-busy') !== 'true', 'free again');
    expect([silent.state.reads, mounted.container.querySelectorAll('[role="alert"]').length]).toEqual([2, 0]);
    silent.state.readable = true;
    await click(must(mounted.container.querySelector('button'), 'Try again'));
    await known(mounted.container);
    expect([toggle(mounted.container).checked, mounted.container.textContent]).toEqual([
      true,
      'Pack modeOn · next launch',
    ]);
  });

  it('looks again when the answer got lost: switched is said as switched, and nobody knows as nobody knows', async () => {
    const daemon = fakeDaemon();
    mounted = await mount(<Page client={daemon.client} />);
    const root = mounted.container;
    await known(root);
    daemon.refusals.push(new Error('socket closed'));
    daemon.state.enabled = false;
    await click(toggle(root));
    await waitFor(() => pageSays().length === 1, 'what is true');
    expect(pageSays('answer')).toEqual(['A ferret: Pack mode is off.']);
    await waitFor(() => !toggle(root).checked, 'the switch to show it');
    daemon.refusals.push(new Error('socket closed'));
    daemon.state.readable = false;
    await click(toggle(root));
    await waitFor(() => pageSays('refused').length === 1, 'that it is not sure');
    expect(pageSays()).toEqual([
      'A ferret: It is not sure whether Pack mode was switched. Look again before you press it.',
    ]);
    expect(toggle(root).checked).toBe(false);
  });

  it('reads a ferret as on, switches it off for the next launch, and says so', async () => {
    const daemon = fakeDaemon();
    mounted = await mount(<Page client={daemon.client} />);
    const root = mounted.container;
    await known(root);
    expect(toggle(root).checked).toBe(true);
    await click(toggle(root));
    await waitFor(() => pageSays('answer').join().includes('takes effect when the ferret restarts'), 'the note');
    expect(daemon.calls).toEqual([
      {
        key: 'PATCH /v1/ferrets/:ferretId/pack',
        init: { params: { ferretId: 'hadi-1' }, body: { enabled: false } },
      },
    ]);
    // The daemon's answer is kept, so the switch does not flip back.
    await waitFor(() => !toggle(root).checked, 'the switch to read off');
  });

  it('says why a refused switch did not change', async () => {
    const daemon = fakeDaemon();
    daemon.refusals.push({ status: 403, message: 'operator access is closed', code: 'forbidden' });
    mounted = await mount(<Page client={daemon.client} />);
    await known(mounted.container);
    await click(toggle(mounted.container));
    await waitFor(() => pageSays().length === 1, 'the refusal');
    expect(pageSays('refused')).toEqual(['A ferret’s Pack mode was not switched: operator access is closed']);
    expect(toggle(mounted.container).checked).toBe(true);
  });

  for (const refused of [false, true])
    it(`says ${refused ? 'a refusal' : 'the answer'} that arrives after the menu is gone`, async () => {
      let settle: () => void = () => undefined;
      const client = {
        call: async (key: string) =>
          key === READ
            ? { enabled: true }
            : await new Promise((resolve, reject) => {
                settle = () =>
                  refused ? reject(Object.assign(new Error('no'), { status: 403 })) : resolve(answer(false));
              }),
      } as unknown as PacksClient;
      mounted = await mount(<Page client={client} />);
      await known(mounted.container);
      await click(toggle(mounted.container));
      await mounted.unmount();
      mounted = undefined;
      settle();
      await waitFor(() => pageSays().length === 1, 'the line');
      expect(pageSays(refused ? 'refused' : 'answer')).toHaveLength(1);
    });

  it('says plainly when the machine gave no words', async () => {
    const daemon = fakeDaemon();
    daemon.refusals.push({ status: 502 });
    mounted = await mount(<Page client={daemon.client} />);
    await known(mounted.container);
    await click(toggle(mounted.container));
    await waitFor(() => pageSays('refused').join().includes('This machine refused the change (502).'), 'the refusal');
  });
});
