/**
 * THE `config-held` REQUEST CARD: the one Requests modal shows each held configuration change with Allow and Refuse. The ask
 * itself approves nothing, so the card acts through the kernel's own routes — Allow is `POST /v1/config/confirm`, Refuse is
 * `POST /v1/config/discard` — and says so when the change moved.
 */
import { describe, expect, it } from 'bun:test';
import { type RequestKind, useRequestKinds } from '@ferretry/app';
import { interact, mount, must } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { ConfigChanged } from '../../../contract/index.ts';
import {
  HeldChangeCard,
  HeldChangeSource,
  heldChangeCard,
  heldChangeKind,
  madeByWords,
} from '../../../app/config-files/held-change-request.tsx';
import { recordingClient } from '../../support/app-client.ts';

const pending = {
  path: 'voice.yaml',
  etag: 'etag-1',
  changes: ['raises the limit from 5 to 50'],
  ask: 'A7',
  madeBy: 'wren',
};

const status = (held: readonly object[]) => ({ directory: '/h/config', files: [], issues: [], pending: held });

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

function card(reply: (route: string) => unknown, held = pending) {
  const recorded = recordingClient(route => reply(route));
  const done: string[] = [];
  const element: ReactNode = (
    <HeldChangeCard
      client={recorded.client}
      pending={held}
      onDone={() => void done.push('done')}
      onRefresh={() => void done.push('refresh')}
    />
  );
  return { ...recorded, done, element };
}

const press = async (root: HTMLElement, selector: string): Promise<void> => {
  await interact(() => must(root.querySelector<HTMLButtonElement>(selector), selector).click());
  await settle();
};

describe('the card of one held change', () => {
  it('shows the file, the daemon’s sentences and who made it', async () => {
    const w = card(() => ({}));
    const view = await mount(w.element);
    const text = view.container.textContent ?? '';
    expect(text).toContain('voice.yaml');
    expect(text).toContain('raises the limit from 5 to 50');
    expect(text).toContain('Made by the ferret :wren.');
    expect(w.calls).toEqual([]);
    await view.unmount();
  });

  it('says plainly when who made it is not known', () => {
    expect(madeByWords(undefined)).toContain('not known');
    expect(madeByWords(undefined)).toContain("outside Ferretry's agent door");
  });

  it('says the owner’s own save is in it too, when the daemon says so', () => {
    expect(madeByWords('wren', true)).toBe('Made by the ferret :wren, and your own save.');
    expect(madeByWords('wren')).toBe('Made by the ferret :wren.');
  });

  it('Allow confirms through the confirm route with the path and the etag it read, then is done', async () => {
    const w = card(() => ({ path: 'voice.yaml', confirmed: true }));
    const view = await mount(w.element);
    await press(view.container, '[data-held-change-allow]');
    expect(w.calls).toEqual([
      { route: 'POST /v1/config/confirm', init: { body: { path: 'voice.yaml', etag: 'etag-1' } } },
    ]);
    expect(w.done).toEqual(['done']);
    await view.unmount();
  });

  it('Refuse drops through the discard route, and never touches confirm', async () => {
    const w = card(() => ({ path: 'voice.yaml', discarded: true }));
    const view = await mount(w.element);
    await press(view.container, '[data-held-change-refuse]');
    expect(w.calls).toEqual([
      { route: 'POST /v1/config/discard', init: { body: { path: 'voice.yaml', etag: 'etag-1' } } },
    ]);
    expect(w.done).toEqual(['done']);
    await view.unmount();
  });

  it('a change that moved says so and asks the list to be read again, on Allow and on Refuse', async () => {
    for (const [selector, reply] of [
      ['[data-held-change-allow]', { path: 'voice.yaml', confirmed: false }],
      ['[data-held-change-refuse]', { path: 'voice.yaml', discarded: false }],
    ] as const) {
      const w = card(() => reply);
      const view = await mount(w.element);
      await press(view.container, selector);
      expect(view.container.querySelector('[data-held-change-failed]')?.textContent).toContain(
        'no longer the one waiting',
      );
      expect(w.done).toEqual(['refresh']);
      await view.unmount();
    }
  });

  it('a refusal (a passkey the daemon will not take, a grant) is its own sentence and nothing is done', async () => {
    const w = card(() => Object.assign(new Error('this device may not confirm a held edit'), { status: 403 }));
    const view = await mount(w.element);
    await press(view.container, '[data-held-change-allow]');
    expect(view.container.querySelector('[data-held-change-failed]')?.textContent).toBe(
      'this device may not confirm a held edit',
    );
    expect(w.done).toEqual(['refresh']);
    await view.unmount();
  });
});

describe('the kind', () => {
  it('lists one card per held change, named by its path and etag, with its Request as the ask', async () => {
    const w = card(route =>
      route === 'GET /v1/config/status' ? status([pending, { ...pending, path: 'limits.yaml' }]) : {},
    );
    const cards = await heldChangeKind(w.client).list();
    expect(cards.map(each => each.title)).toEqual(['Held change to voice.yaml', 'Held change to limits.yaml']);
    expect(cards[0]).toMatchObject({ key: 'config-held:voice.yaml@etag-1', ask: 'A7', pending: true });
    expect(w.calls).toEqual([{ route: 'GET /v1/config/status', init: {} }]);
  });

  it('a card keeps the instant it was first seen, and has no ask when the daemon named none', () => {
    const w = card(() => ({}));
    const bare = { path: 'a.yaml', etag: 'e', changes: ['x'] };
    const first = heldChangeCard(w.client, bare);
    expect('ask' in first).toBe(false);
    expect(heldChangeCard(w.client, bare).raisedAt).toBe(first.raisedAt);
  });

  it('is told of a change by the kernel’s own config frame', async () => {
    const w = card(() => ({}));
    const seen: string[] = [];
    const stop = heldChangeKind(w.client).subscribe?.(() => void seen.push('changed'));
    w.emit(ConfigChanged, { plugin: 'voice', path: 'voice.yaml', state: 'held', etag: 'e' });
    expect(seen).toEqual(['changed']);
    stop?.();
  });

  it('with no way to subscribe it hears nothing and stops nothing', () => {
    const stop = heldChangeKind({ call: async () => ({}) as never }).subscribe?.(() => undefined);
    expect(stop?.()).toBeUndefined();
  });
});

describe('the background source', () => {
  it('registers the kind for its machine while mounted, and draws nothing; the card it lists draws itself', async () => {
    const w = card(route => (route === 'GET /v1/config/status' ? status([pending]) : {}));
    let seen: readonly RequestKind[] = [];
    function Probe() {
      seen = useRequestKinds('daemon-1');
      return null;
    }
    const view = await mount(
      <>
        <HeldChangeSource daemon="daemon-1" client={w.client} />
        <Probe />
      </>,
    );
    expect(view.container.innerHTML).toBe('');
    expect(seen).toHaveLength(1);
    const cards = await seen[0]?.list();
    expect(cards?.[0]?.title).toBe('Held change to voice.yaml');
    const drawn = await mount(<>{cards?.[0]?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    expect(drawn.container.textContent).toContain('raises the limit from 5 to 50');
    await drawn.unmount();
    await view.unmount();
    expect(seen).toHaveLength(1);
  });
});
