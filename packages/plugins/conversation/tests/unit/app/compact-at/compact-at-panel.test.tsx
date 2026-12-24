import { afterEach, describe, expect, it } from 'bun:test';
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
import { CompactAtLoader, CompactAtPanel } from '../../../../app/compact-at/compact-at-panel.tsx';
import type { CompactAtFormHost } from '../../../../app/compact-at/compact-at-form.tsx';
import { type CallHandler, fakeClient, refusal } from '../../../support/app/fake-client.ts';
import { withClient } from '../../../support/app/client.tsx';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetPageLines();
});

const READ_ROUTE = 'GET /v1/ferrets/:ferretId/compact-at';
const PATCH_ROUTE = 'PATCH /v1/ferrets/:ferretId/compact-at';
const READ = { own: 250_000, effective: 250_000, window: 1_000_000, restartRequired: true, note: 'At next launch.' };
const DEFAULT = { effective: 'auto', restartRequired: false, note: 'Default.' };

const host = (notes: string[], closes: number[]): CompactAtFormHost => ({
  close: () => closes.push(1),
  notify: note => notes.push(note),
  refused: () => undefined,
});

const settle = (ready: () => boolean, what: string) => settleUntil(ready, what, interact);
const radio = (root: HTMLElement, value: string) =>
  root.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`);
const toggle = (root: HTMLElement) =>
  must(root.querySelector<HTMLButtonElement>('[data-compact-at-panel] > button'), 'the toggle');

/** A per-daemon view's place (shell contract S1) whose every route reads `authority`; `press` runs `unlock` first. */
const placeOf = (authority: Authority, unlock: () => Promise<boolean> = async () => true): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online: true,
  authority: () => authority,
  authorityOf: () => authority,
  press: async act => (authority.kind === 'locked' && !(await unlock()) ? undefined : await act()),
});

const openPanel = async (
  routes: Readonly<Record<string, CallHandler>>,
  subject: string | null = 'f1',
  place?: ViewPlace,
) => {
  const client = fakeClient(routes);
  const panel = <CompactAtPanel {...(subject === null ? {} : { subject })} />;
  mounted = await mount(
    withClient(client, place === undefined ? panel : <WithViewPlace place={place}>{panel}</WithViewPlace>),
  );
  return { client, root: mounted.container };
};

describe('Compact memory at in the ferret toolbar', () => {
  it('is hidden from someone who cannot control the ferret, and asks the daemon nothing', async () => {
    for (const refusal of ['not-granted', 'device-not-granted'] as const) {
      const { root, client } = await openPanel(
        { [READ_ROUTE]: () => READ },
        'f1',
        placeOf({ kind: 'refused', refusal }),
      );
      expect(root.querySelector('[data-compact-at-panel]')).toBeNull();
      expect(client.calls).toEqual([]);
      await mounted?.unmount();
      mounted = undefined;
    }
  });

  it('is off, with the reason as its title, while this device does not know yet what it may do', async () => {
    const { root } = await openPanel({ [READ_ROUTE]: () => READ }, 'f1', placeOf({ kind: 'unknown' }));
    expect(toggle(root).disabled).toBe(true);
    expect(toggle(root).title).toBe('Checking what this device may do…');
  });

  it('on a locked machine a save asks for the unlock first, and a dismissed one sends nothing', async () => {
    let asked = 0;
    const { client, root } = await openPanel(
      { [READ_ROUTE]: () => DEFAULT, [PATCH_ROUTE]: () => ({ effective: 200_000, restartRequired: true, note: 'x' }) },
      'f1',
      placeOf({ kind: 'locked' }, async () => {
        asked += 1;
        return false;
      }),
    );
    expect(toggle(root).disabled).toBe(false);
    await interact(() => toggle(root).click());
    await settle(() => radio(root, '200000') !== null, 'the form');
    await interact(() => radio(root, '200000')?.click());
    await interact(() =>
      must(root.querySelector('form'), 'the form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    );
    await settle(() => asked === 1, 'the unlock');
    expect(client.callsTo(PATCH_ROUTE)).toEqual([]);
  });

  it('says Default when the toolbar read fails', async () => {
    const { root } = await openPanel(
      {
        [READ_ROUTE]: () => {
          throw refusal(503, 'down', 'down');
        },
      },
      'f1',
      placeOf({ kind: 'open' }),
    );
    await settle(() => toggle(root).textContent?.includes('Default') === true, 'the default label');
    expect(toggle(root).disabled).toBe(false);
  });

  it('draws nothing when the toolbar names no ferret', async () => {
    const { root, client } = await openPanel({}, null);
    expect(root.querySelector('[data-compact-at-panel]')).toBeNull();
    expect(client.calls).toEqual([]);
  });

  it('says Default for a ferret with no value, and describes one that has a value', async () => {
    const plain = await openPanel({ [READ_ROUTE]: () => DEFAULT });
    await settle(() => plain.client.calls.length > 0, 'the read');
    expect(toggle(plain.root).textContent).toContain('Compact memory at…');
    expect(toggle(plain.root).textContent).toContain('Default');
    await mounted?.unmount();
    const own = await openPanel({ [READ_ROUTE]: () => READ });
    await settle(() => toggle(own.root).textContent?.includes('250k') === true, 'the ferret’s own value');
  });

  it('says that a size is not used, and why, until another one is chosen and saved', async () => {
    const why = 'Compact memory at 250k is not used: the reason.';
    const { root } = await openPanel({
      [READ_ROUTE]: () => ({ own: 250_000, effective: 'auto', restartRequired: false, note: why }),
      [PATCH_ROUTE]: () => ({ effective: 200_000, restartRequired: true, note: 'At next launch.' }),
    });
    await settle(() => toggle(root).textContent?.includes('250k (not used)') === true, 'the label');
    await interact(() => toggle(root).click());
    await settle(() => radio(root, '250000') !== null, 'the form');
    const said = () => must(root.querySelector('.fy-action-form__note'), 'the line').textContent;
    expect(said()).toBe(why);
    await interact(() => radio(root, '200000')?.click());
    expect(said()).toBe('Takes effect when the ferret restarts.');
    await interact(() =>
      must(root.querySelector('form'), 'the form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    );
    await settle(() => toggle(root).textContent?.includes('200k') === true, 'the saved size');
    expect(toggle(root).textContent).not.toContain('not used');
  });

  /** What the daemon answers for a ferret without a size of its own, also when its runtime sets 250k: it does not know that size. */
  const openWithoutOwnSize = async () => {
    const opened = await openPanel({
      [READ_ROUTE]: () => ({ effective: 'auto', restartRequired: false, note: 'Its runtime decides.' }),
      [PATCH_ROUTE]: () => ({ effective: 'auto', restartRequired: true, note: 'At next launch.' }),
    });
    await interact(() => toggle(opened.root).click());
    await settle(() => radio(opened.root, 'auto') !== null, 'the form');
    const said = () => must(opened.root.querySelector('.fy-action-form__note'), 'the line').textContent;
    const save = () => must(opened.root.querySelector<HTMLButtonElement>('[data-action-submit]'), 'Save');
    return { ...opened, said, save };
  };

  it('marks no choice for a ferret whose runtime decides, and says so', async () => {
    const { root, said, save } = await openWithoutOwnSize();
    expect(root.querySelectorAll('input[type="radio"]')).toHaveLength(5);
    expect(root.querySelectorAll('input[type="radio"]:checked')).toHaveLength(0);
    expect(said()).toBe('Its runtime decides.');
    expect(save().disabled).toBe(true);
    // A screen reader hears why nothing is marked where the choices are.
    const group = must(root.querySelector('.fy-action-form__fieldset'), 'the choices');
    expect(must(root.querySelector('.fy-action-form__note'), 'the line').id).toBe(
      group.getAttribute('aria-describedby') ?? 'none',
    );
  });

  it('marks no choice and says so when the setting cannot be read and the ferret has none that is known', async () => {
    const client = fakeClient({
      [READ_ROUTE]: () => {
        throw refusal(500, 'internal', 'nope');
      },
    });
    mounted = await mount(
      <CompactAtLoader client={client} ferretId="f1" host={host([], [])} onSaved={() => undefined} own={undefined} />,
    );
    const root = mounted.container;
    await settle(() => radio(root, 'auto') !== null, 'the form');
    expect(root.querySelectorAll('input[type="radio"]:checked')).toHaveLength(0);
    expect(root.textContent).toContain('The current setting could not be read. You can still choose one.');
  });

  it('saves Auto for one ferret whose runtime sets 250k', async () => {
    const { client, root, said, save } = await openWithoutOwnSize();
    await interact(() => radio(root, 'auto')?.click());
    expect(said()).toBe('Takes effect when the ferret restarts.');
    expect(save().disabled).toBe(false);
    await interact(() =>
      must(root.querySelector('form'), 'the form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    );
    await settle(() => toggle(root).textContent?.includes('Auto') === true, 'the saved Auto');
    expect(client.callsTo(PATCH_ROUTE).map(call => call.body)).toEqual([{ compactAt: 'auto' }]);
  });

  it('shows a note while it reads, then the form on what the daemon answered', async () => {
    let release: (answer: unknown) => void = () => undefined;
    const pending = new Promise(resolve => {
      release = resolve;
    });
    const client = fakeClient({ [READ_ROUTE]: () => pending });
    mounted = await mount(
      <CompactAtLoader client={client} ferretId="f1" host={host([], [])} onSaved={() => undefined} own={undefined} />,
    );
    expect(mounted.container.textContent).toContain('Reading the current setting…');
    await interact(() => release(READ));
    await settle(() => radio(mounted?.container as HTMLElement, '250000')?.checked === true, 'the 250k choice');
  });

  it('still opens a working form when the read fails, on the ferret’s own value', async () => {
    const client = fakeClient({
      [READ_ROUTE]: () => {
        throw refusal(500, 'internal', 'nope');
      },
    });
    mounted = await mount(
      <CompactAtLoader client={client} ferretId="f1" host={host([], [])} onSaved={() => undefined} own={400_000} />,
    );
    await settle(() => radio(mounted?.container as HTMLElement, '400000')?.checked === true, 'the 400k choice');
  });

  it('saves through the daemon, says its note on the page, and shows the saved value on the toggle', async () => {
    const { client, root } = await openPanel({
      [READ_ROUTE]: () => DEFAULT,
      [PATCH_ROUTE]: () => ({ effective: 200_000, restartRequired: true, note: 'At next launch.' }),
    });
    await interact(() => toggle(root).click());
    expect(toggle(root).getAttribute('aria-expanded')).toBe('true');
    must(root.querySelector('fieldset[aria-label="Compact memory at"]'), 'the open form');
    await settle(() => radio(root, '200000') !== null, 'the form');
    await interact(() => radio(root, '200000')?.click());
    await interact(() =>
      must(root.querySelector('form'), 'the form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    );
    await settle(() => pageSays().length === 1, 'the note');
    expect(client.calls.map(call => call.route)).toEqual([READ_ROUTE, READ_ROUTE, PATCH_ROUTE]);
    expect(client.callsTo(PATCH_ROUTE)[0]?.body).toEqual({ compactAt: 200_000 });
    expect(pageSays('answer')).toEqual(['A ferret: At next launch.']);
    expect(root.querySelector('form')).toBeNull();
    expect(toggle(root).textContent).toContain('200k');
  });

  it('says a refusal on the page when the menu is gone before the daemon answers', async () => {
    let refuse: (reason: Error) => void = () => undefined;
    const { root } = await openPanel({
      [READ_ROUTE]: () => DEFAULT,
      [PATCH_ROUTE]: () => new Promise((_, reject) => (refuse = reject)),
    });
    await interact(() => toggle(root).click());
    await settle(() => radio(root, '200000') !== null, 'the form');
    await interact(() => radio(root, '200000')?.click());
    await interact(() =>
      must(root.querySelector('form'), 'the form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    );
    await mounted?.unmount();
    mounted = undefined;
    refuse(new Error('larger than this model’s window'));
    await settle(() => pageSays().length === 1, 'the refusal');
    expect(pageSays('refused')).toEqual(['A ferret’s memory size was not changed: larger than this model’s window']);
  });
});
