/**
 * "GitHub @x needs signing in" in the Requests window: this plugin's kind is the one card that draws it (the Agenda's right-question kind
 * leaves a notice out). It lists only this plugin's open notice by its raise key, draws the daemon's words and ONE button that opens
 * Settings › GitHub, and never a field to type into. A machine with no Agenda lists nothing.
 */
import { describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { gitAccountRows, gitSignedOutKind } from '../../../app/features/sign-in-request/sign-in-request-kind.tsx';

const AT = '2026-12-28T20:00:00.000Z';
const KEY = 'git-accounts.signed-out:acct-1:1766900000000';

const whole = (over: Record<string, unknown> = {}) => ({
  title: 'GitHub @octo needs signing in',
  why: 'Ferrets cannot push or open pull requests with it. Sign it in again in Settings › GitHub.',
  raiseKey: KEY,
  state: 'open',
  version: 1,
  ...over,
});

const client = (rows: readonly object[], wholes: Record<string, object>, down = false) => ({
  call: async (route: string, init?: { params?: { ask?: string } }): Promise<unknown> => {
    if (route === 'GET /v1/agenda/asks') {
      if (down) throw new DaemonCallError(0, 'plugin_paused', 'Agenda is off on this daemon.');
      return { rows };
    }
    const found = wholes[init?.params?.ask ?? ''];
    if (found === undefined) throw new DaemonCallError(404, 'not_found', 'no such ask');
    return found;
  },
});

const cards = async (c: ReturnType<typeof client>, open: () => void = () => undefined) =>
  await gitSignedOutKind(c as never, open).list();

describe('signed-out GitHub accounts in the window', () => {
  it('lists only the signed-out notice by its key; a merge or command question is the Agenda kind’s, never this one', async () => {
    const list = await cards(
      client(
        [
          { id: 'A1', raiser: 'git-accounts', type: 'notice', at: AT },
          { id: 'A2', raiser: 'git-accounts', type: 'notice', at: AT },
          { id: 'A3', raiser: 'logins', at: AT },
          { id: 'A4', raiser: 'git-accounts', type: 'notice', at: AT },
        ],
        {
          A1: whole(),
          A2: whole({ raiseKey: 'merge-press:abc:1', title: 'wants to merge' }),
          A3: whole(),
          A4: whole({ state: 'answered' }),
        },
      ),
    );
    expect(list.map(card => card.ask)).toEqual(['A1']);
    expect(list[0]).toMatchObject({ pending: true, raisedAsNotice: true, title: 'GitHub @octo needs signing in' });
  });

  it('a merge question whose read FAILS is no card of this kind: only a notice is a signed-out account', async () => {
    const both = {
      call: async (route: string, init?: { params?: { ask?: string } }): Promise<unknown> => {
        if (route === 'GET /v1/agenda/asks')
          return {
            rows: [
              { id: 'A1', raiser: 'git-accounts', type: 'yesno', title: 'wants to merge', at: AT },
              { id: 'A2', raiser: 'git-accounts', type: 'notice', at: AT },
            ],
          };
        if (init?.params?.ask === 'A2') return whole();
        throw new DaemonCallError(500, 'internal', 'the read broke');
      },
    };
    const list = await gitSignedOutKind(both as never, () => undefined).list();
    expect(list.map(card => card.ask)).toEqual(['A2']);
  });

  it('skips a row it cannot read', () => {
    expect(
      gitAccountRows({ rows: [{ id: 'A1', raiser: 'git-accounts', type: 'notice', at: AT }, { bad: 1 }] }),
    ).toEqual([{ id: 'A1', at: AT }]);
  });

  it('draws the daemon words and one button, and nothing to type', async () => {
    const [card] = await cards(client([{ id: 'A1', raiser: 'git-accounts', type: 'notice', at: AT }], { A1: whole() }));
    expect(card?.anywhere).toBe(true);
    const html = renderToStaticMarkup(card?.render({ onDone: () => undefined, onRefresh: () => undefined }) as never);
    // The window draws the title as the card's heading: the card says it once, never again.
    expect(html).not.toContain('GitHub @octo needs signing in');
    expect(html).toContain('cannot push');
    expect(html.match(/<button/gu)).toHaveLength(1);
    expect(html).not.toMatch(/<(input|textarea|select)/u);
  });

  it('the button opens the GitHub sign-in page and then leaves the card', async () => {
    const calls: string[] = [];
    const [card] = await cards(
      client([{ id: 'A1', raiser: 'git-accounts', type: 'notice', at: AT }], { A1: whole() }),
      () => calls.push('open'),
    );
    const element = card?.render({ onDone: () => calls.push('done'), onRefresh: () => undefined }) as ReactElement<{
      onOpen: () => void;
    }>;
    element.props.onOpen();
    expect(calls).toEqual(['open', 'done']);
  });

  it('a hiccup of the line is NOT "nothing is waiting": a failed list throws, so the window keeps what it last listed', async () => {
    const broke = {
      call: async (): Promise<unknown> => {
        throw new DaemonCallError(500, 'internal', 'the list broke');
      },
    };
    await expect(gitSignedOutKind(broke as never, () => undefined).list()).rejects.toThrow('the list broke');
  });

  it('one ask that cannot be read stands as a small card and hides no other; every read failing (the line is down) throws; an ask that is gone is left out', async () => {
    const wholes = { A1: whole() };
    const second = { id: 'A2', raiser: 'git-accounts', type: 'notice', at: AT };
    const listed = [{ id: 'A1', raiser: 'git-accounts', type: 'notice', at: AT }, second];
    const failing = {
      call: async (route: string, init?: { params?: { ask?: string } }): Promise<unknown> => {
        if (route === 'GET /v1/agenda/asks') return { rows: listed };
        if (init?.params?.ask === 'A1') return wholes.A1;
        throw new DaemonCallError(500, 'internal', 'the read broke');
      },
    };
    const partly = await gitSignedOutKind(failing as never, () => undefined).list();
    expect(partly.map(card => [card.ask, card.version])).toEqual([
      ['A1', expect.any(String)],
      ['A2', 'unread'],
    ]);
    // Even when EVERY read fails (one question, and it is the broken one) the way to its page stands: only the list itself failing throws.
    const only = await gitSignedOutKind(
      {
        call: async (route: string): Promise<unknown> =>
          route === 'GET /v1/agenda/asks' ? failing.call(route) : failing.call(route, { params: { ask: 'A2' } }),
      } as never,
      () => undefined,
    ).list();
    expect(only.map(card => [card.ask, card.version])).toEqual([
      ['A1', 'unread'],
      ['A2', 'unread'],
    ]);
    // A2 is gone (404): left out, A1 still stands.
    const gone = await gitSignedOutKind(client(listed, wholes) as never, () => undefined).list();
    expect(gone.map(card => card.ask)).toEqual(['A1']);
  });

  it('an ask of a shape this build cannot read stands as a small card, and the next one still draws: two asks, one strange = two cards', async () => {
    const listed = [
      { id: 'A1', raiser: 'git-accounts', type: 'notice', at: AT },
      { id: 'A2', raiser: 'git-accounts', type: 'notice', at: AT },
    ];
    const list = await gitSignedOutKind(
      client(listed, { A1: { nonsense: true }, A2: whole() }) as never,
      () => undefined,
    ).list();
    expect(list.map(card => [card.ask, card.version])).toEqual([
      ['A1', 'unread'],
      ['A2', expect.any(String)],
    ]);
  });

  it('Open puts the whole batch off when the host gives later(), and only marks the card done when it does not (yet)', async () => {
    const calls: string[] = [];
    const [card] = await gitSignedOutKind(
      client([{ id: 'A1', raiser: 'git-accounts', type: 'notice', at: AT }], { A1: whole() }) as never,
      () => calls.push('open'),
    ).list();
    if (card === undefined) throw new Error('no card');
    const press = (hooks: object): void =>
      (
        card.render({ onDone: () => calls.push('done'), onRefresh: () => undefined, ...hooks }) as ReactElement<{
          onOpen: () => void;
        }>
      ).props.onOpen();
    press({ later: () => calls.push('later') });
    press({});
    expect(calls).toEqual(['open', 'later', 'open', 'done']);
  });

  it('lists nothing when Agenda is off', async () => {
    expect(await cards(client([], {}, true))).toEqual([]);
  });
});
