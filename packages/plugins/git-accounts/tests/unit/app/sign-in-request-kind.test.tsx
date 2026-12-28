/**
 * "GitHub @x needs signing in" in the Requests window: this plugin's kind is the one card that draws it (the Agenda's right-question kind
 * leaves a notice out). It lists only this plugin's open notice by its raise key, draws the daemon's words and ONE button that opens
 * Settings › GitHub, and never a field to type into. A machine with no Agenda lists nothing.
 */
import { describe, expect, it } from 'bun:test';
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
      if (down) throw new Error('plugin paused');
      return { rows };
    }
    const found = wholes[init?.params?.ask ?? ''];
    if (found === undefined) throw new Error('not found');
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
          { id: 'A1', raiser: 'git-accounts', at: AT },
          { id: 'A2', raiser: 'git-accounts', at: AT },
          { id: 'A3', raiser: 'logins', at: AT },
          { id: 'A4', raiser: 'git-accounts', at: AT },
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

  it('skips a row it cannot read', () => {
    expect(gitAccountRows({ rows: [{ id: 'A1', raiser: 'git-accounts', at: AT }, { bad: 1 }] })).toEqual([
      { id: 'A1', at: AT },
    ]);
  });

  it('draws the daemon words and one button, and nothing to type', async () => {
    const [card] = await cards(client([{ id: 'A1', raiser: 'git-accounts', at: AT }], { A1: whole() }));
    const html = renderToStaticMarkup(card?.render({ onDone: () => undefined, onRefresh: () => undefined }) as never);
    expect(html).toContain('GitHub @octo needs signing in');
    expect(html).toContain('cannot push');
    expect(html.match(/<button/gu)).toHaveLength(1);
    expect(html).not.toMatch(/<(input|textarea|select)/u);
  });

  it('the button opens the GitHub sign-in page and then leaves the card', async () => {
    const calls: string[] = [];
    const [card] = await cards(client([{ id: 'A1', raiser: 'git-accounts', at: AT }], { A1: whole() }), () =>
      calls.push('open'),
    );
    const element = card?.render({ onDone: () => calls.push('done'), onRefresh: () => undefined }) as ReactElement<{
      onOpen: () => void;
    }>;
    element.props.onOpen();
    expect(calls).toEqual(['open', 'done']);
  });

  it('lists nothing when Agenda is off', async () => {
    expect(await cards(client([], {}, true))).toEqual([]);
  });
});
