import { afterEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import type { Authority, ViewPlace } from '@ferretry/app';
import {
  forgetPageLines,
  interact,
  type Mounted,
  mount,
  must,
  pageSays,
  settleUntil,
  WithViewPlace,
} from '@ferretry/app/testing';
import { patchFerretHypermedia, readFerretHypermedia } from '../../../../app/toolbar/hypermedia-api.ts';
import { HypermediaPanel } from '../../../../app/toolbar/hypermedia-panel.tsx';
import type { HypermediaState } from '@ferretry/core-mailbox/contract';
import { type CallHandler, fakeClient, refusal } from '../../../support/app/fake-client.ts';
import { withClient } from '../../../support/app/client.tsx';

const READ_ROUTE = 'GET /v1/ferrets/:ferretId/hypermedia';
const PATCH_ROUTE = 'PATCH /v1/ferrets/:ferretId/hypermedia';

/** What the route serves for a ferret nobody touched the switch on: interactive, so the mode default is on. */
const SUMMARY: HypermediaState = { enabled: true };

const answering: CallHandler = call => {
  const enabled = (call.body as { enabled: boolean }).enabled;
  return {
    restartRequired: true,
    note: `Hypermedia is ${enabled ? 'on' : 'off'}. This ferret is running, so it takes effect when the ferret restarts.`,
  };
};

/** A per-daemon view's place (shell contract S1) whose every route reads `authority`; `press` runs `unlock` first. */
const placeOf = (authority: Authority, unlock: () => Promise<boolean> = async () => true): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online: true,
  authority: () => authority,
  authorityOf: () => authority,
  press: async act => (authority.kind === 'locked' && !(await unlock()) ? undefined : await act()),
});

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetPageLines();
});

const settle = (ready: () => boolean, what: string) => settleUntil(ready, what, interact);
const switchOf = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('[data-hypermedia-switch]');

describe('Hypermedia in the ferret toolbar', () => {
  it('offers nothing to a reader who cannot control this ferret, and asks the daemon nothing', async () => {
    const client = fakeClient({ [READ_ROUTE]: () => SUMMARY, [PATCH_ROUTE]: answering });
    mounted = await mount(
      withClient(
        client,
        <WithViewPlace place={placeOf({ kind: 'refused', refusal: 'not-granted' })}>
          <HypermediaPanel subject="ferret-hadi" />
        </WithViewPlace>,
      ),
    );
    expect(switchOf(mounted.container)).toBeNull();
    expect(client.calls).toEqual([]);
  });

  it('is off with the reason while this device does not know what it may do', async () => {
    const client = fakeClient({ [READ_ROUTE]: () => SUMMARY, [PATCH_ROUTE]: answering });
    mounted = await mount(
      withClient(
        client,
        <WithViewPlace place={placeOf({ kind: 'unreadable' })}>
          <HypermediaPanel subject="ferret-hadi" />
        </WithViewPlace>,
      ),
    );
    const root = mounted.container;
    await settle(() => switchOf(root)?.getAttribute('data-hypermedia-switch') === 'on', 'the switch to read on');
    expect(switchOf(root)?.disabled).toBe(true);
    expect(switchOf(root)?.title).toContain('could not read what it may do');
  });

  it('on a locked machine the switch asks for the unlock first, and a dismissed one switches nothing', async () => {
    const client = fakeClient({ [READ_ROUTE]: () => SUMMARY, [PATCH_ROUTE]: answering });
    mounted = await mount(
      withClient(
        client,
        <WithViewPlace place={placeOf({ kind: 'locked' }, async () => false)}>
          <HypermediaPanel subject="ferret-hadi" />
        </WithViewPlace>,
      ),
    );
    const root = mounted.container;
    await settle(() => switchOf(root)?.getAttribute('data-hypermedia-switch') === 'on', 'the switch to read on');
    await interact(() => must(switchOf(root), 'the switch').click());
    await settle(() => pageSays().length === 1, 'the note');
    expect(pageSays('refused').join()).toContain('wants your passkey first');
    expect(client.callsTo(PATCH_ROUTE)).toEqual([]);
    expect(switchOf(root)?.getAttribute('data-hypermedia-switch')).toBe('on');
  });

  it('reads an untouched interactive ferret as on, switches it off for the next launch, and says so', async () => {
    const client = fakeClient({ [READ_ROUTE]: () => SUMMARY, [PATCH_ROUTE]: answering });
    mounted = await mount(withClient(client, <HypermediaPanel subject="ferret-hadi" />));
    const root = mounted.container;
    await settle(() => switchOf(root)?.getAttribute('data-hypermedia-switch') === 'on', 'the switch to read on');
    const toggle = must(switchOf(root), 'the switch');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.textContent).toContain('On');
    await interact(() => toggle.click());
    await settle(() => pageSays().length === 1, 'the note');
    expect(client.callsTo(PATCH_ROUTE).map(call => [call.params, call.body])).toEqual([
      [{ ferretId: 'ferret-hadi' }, { enabled: false }],
    ]);
    expect(pageSays('answer').join()).toContain('takes effect when the ferret restarts');
    // The daemon's answer wins, so the switch does not flip back.
    expect(switchOf(root)?.getAttribute('aria-pressed')).toBe('false');

    client.on(PATCH_ROUTE, () => {
      throw refusal(403, 'forbidden', 'operator access is closed');
    });
    await interact(() => must(switchOf(root), 'the switch').click());
    await settle(() => pageSays('refused').length === 1, 'the refusal');
    expect(pageSays('refused').join()).toContain('operator access is closed');
    expect(switchOf(root)?.getAttribute('aria-pressed')).toBe('false');
  });

  it('says that it IS switched when only the answer got lost, and that it is not sure when nobody can say', async () => {
    let stands = true;
    let readable = true;
    const client = fakeClient({
      [READ_ROUTE]: () => {
        if (!readable) throw new Error('no answer');
        return { enabled: stands };
      },
      [PATCH_ROUTE]: call => {
        stands = (call.body as { enabled: boolean }).enabled;
        throw new Error('socket closed');
      },
    });
    mounted = await mount(withClient(client, <HypermediaPanel subject="ferret-hadi" />));
    const root = mounted.container;
    const shows = () => switchOf(root)?.getAttribute('data-hypermedia-switch');
    await settle(() => shows() === 'on', 'the switch to read on');
    await interact(() => must(switchOf(root), 'the switch').click());
    await settle(() => pageSays('answer').length === 1, 'what is true');
    expect(pageSays()).toEqual(['A ferret: Hypermedia is off.']);
    expect(shows()).toBe('off');
    readable = false;
    await interact(() => must(switchOf(root), 'the switch').click());
    await settle(() => pageSays('refused').length === 1, 'that it is not sure');
    expect(pageSays()).toEqual([
      'A ferret: It is not sure whether Hypermedia was switched. Look again before you press it.',
    ]);
    expect(shows()).toBe('off');
  });

  it('draws nothing when the toolbar names no ferret', async () => {
    const client = fakeClient();
    mounted = await mount(withClient(client, <HypermediaPanel />));
    expect(switchOf(mounted.container)).toBeNull();
    expect(client.calls).toEqual([]);
  });

  it('stays disabled while the ferret cannot be read, says so, and looks again when asked', async () => {
    const second = Promise.withResolvers<HypermediaState>();
    const third = Promise.withResolvers<HypermediaState>();
    const answers = [Promise.reject(refusal(404, 'not_found', 'no such ferret')), second.promise, third.promise];
    const client = fakeClient({ [READ_ROUTE]: () => answers.shift() });
    mounted = await mount(withClient(client, <HypermediaPanel subject="gone" />));
    const root = mounted.container;
    const again = () => root.querySelector<HTMLButtonElement>('[data-hypermedia-again]');
    await settle(() => again() !== null, 'the way to look again');
    expect(switchOf(root)?.disabled).toBe(true);
    expect(switchOf(root)?.getAttribute('data-hypermedia-switch')).toBe('unknown');
    expect(switchOf(root)?.textContent).toBe('HypermediaCould not read it');
    // While it reads the button stays, says that it works, and takes no second press.
    await interact(() => must(again(), 'Try again').click());
    expect(again()?.getAttribute('aria-busy')).toBe('true');
    await interact(() => must(again(), 'Try again').click());
    expect(client.callsTo(READ_ROUTE)).toHaveLength(2);
    second.reject(new Error('no answer'));
    await settle(() => again()?.getAttribute('aria-busy') !== 'true', 'the button to be free again');
    expect(switchOf(root)?.textContent).toBe('HypermediaCould not read it');
    await interact(() => must(again(), 'Try again').click());
    third.resolve({ enabled: false });
    await settle(() => switchOf(root)?.getAttribute('data-hypermedia-switch') === 'off', 'the switch to read off');
    expect(again()).toBeNull();
  });

  it('reads the switch from the route that serves it, as the contract spells it, and refuses any other shape', async () => {
    const on = fakeClient({ [READ_ROUTE]: () => ({ enabled: true }) satisfies HypermediaState });
    expect(await readFerretHypermedia(on, 'f')).toBe(true);
    const off = fakeClient({ [READ_ROUTE]: () => ({ enabled: false }) satisfies HypermediaState });
    expect(await readFerretHypermedia(off, 'f')).toBe(false);
    // Today's ferret view and Ferrets' summary are not what this route serves.
    const view = fakeClient({ [READ_ROUTE]: () => ({ config: { mode: 'auto', hypermedia: true } }) });
    await expect(readFerretHypermedia(view, 'f')).rejects.toThrow();
  });

  it('passes a refusal through with its status and a request id on the write', async () => {
    const client = fakeClient({
      [PATCH_ROUTE]: () => {
        throw refusal(502, 'bad_gateway', 'HTTP 502');
      },
    });
    const refused = await patchFerretHypermedia(client, 'ferret-hadi', true).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DaemonCallError);
    expect(refused).toMatchObject({ status: 502 });
    expect(client.calls[0]?.headers['x-fy-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
  });
});

for (const fail of [false, true]) {
  it(`spins on the switch, sends once and clears on ${fail ? 'refusal' : 'success'}`, async () => {
    let release!: () => void;
    const client = fakeClient({
      [READ_ROUTE]: () => SUMMARY,
      [PATCH_ROUTE]: async () => {
        await new Promise<void>(resolve => {
          release = resolve;
        });
        if (fail) throw new Error('Switch refused');
        return { restartRequired: true, note: 'Saved' };
      },
    });
    mounted = await mount(withClient(client, <HypermediaPanel subject="f" />));
    const root = mounted.container;
    await settle(() => switchOf(root)?.getAttribute('data-hypermedia-switch') === 'on', 'read switch');
    await interact(() => {
      const button = must(switchOf(root), 'switch');
      button.click();
      button.click();
    });
    expect(client.callsTo(PATCH_ROUTE)).toHaveLength(1);
    expect(switchOf(root)?.getAttribute('aria-busy')).toBe('true');
    expect(switchOf(root)?.querySelector('[data-spinner]')).not.toBeNull();
    await interact(() => release());
    expect(switchOf(root)?.hasAttribute('aria-busy')).toBe(false);
    expect(switchOf(root)?.querySelector('[data-spinner]')).toBeNull();
    expect(pageSays(fail ? 'refused' : 'answer').join()).toContain(
      // The answer got lost, and the switch stands as before: that is said, never what the line broke with.
      fail ? 'A ferret’s Hypermedia was not switched. Try again.' : 'Saved',
    );
  });
}
