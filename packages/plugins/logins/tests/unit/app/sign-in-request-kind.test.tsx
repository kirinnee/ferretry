/**
 * An ended login in the Requests window: Logins' kind draws an ended login only while a ferret waits for it (the daemon raises a quiet one
 * below the blocking urgency), and the "sign-ins end soon" request (no key); every card is the daemon's words and ONE button that opens
 * Settings › Logins, at the login when the key names it, and never a field to type into.
 */
import { describe, expect, it } from 'bun:test';
import type { RequestCard, RequestKind } from '@ferretry/app';
import { DaemonCallError, useOptionalRouter, useRequestKinds } from '@ferretry/app';
import { interact, mount, RouterProvider } from '@ferretry/app/testing';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import {
  loginCardOf,
  loginRows,
  loginSignInKind,
  LoginSignInRequestSource,
} from '../../../app/features/sign-in-request/sign-in-request-kind.tsx';
import { ENDED_BLOCKING_URGENCY, ENDED_QUIET_URGENCY } from '../../../contract/ended-urgency.ts';

const AT = '2026-12-28T20:00:00.000Z';
const ENDED = 'logins.login-ended:claude-4:3';

const whole = (over: Record<string, unknown> = {}) => ({
  title: 'claude-4 needs signing in again',
  why: 'Sign it in again in Settings › Logins. 2 ferrets are waiting for it.',
  raiseKey: ENDED,
  state: 'open',
  version: 2,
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

const row = (id: string, urgency: number, over: Record<string, unknown> = {}) => ({
  id,
  raiser: 'logins',
  urgency,
  at: AT,
  ...over,
});

const cards = async (c: ReturnType<typeof client>, open: (login: string | undefined) => void = () => undefined) =>
  await loginSignInKind(c as never, open).list();

/** The kinds the window saw over one step to another page. */
const kindsOverAStep = async (): Promise<ReadonlySet<RequestKind>> => {
  const seen = new Set<RequestKind>();
  let step: ((to: string) => void) | undefined;
  const machine = client([], {}) as never;
  function Window() {
    step = useOptionalRouter()?.navigate;
    const kinds = useRequestKinds('m');
    for (const kind of kinds) seen.add(kind);
    return <LoginSignInRequestSource client={machine} daemon="m" />;
  }
  const mounted = await mount(
    <RouterProvider>
      <Window />
    </RouterProvider>,
  );
  await interact(() => step?.('/d/m/board'));
  await mounted.unmount();
  return seen;
};

describe('login Requests in the window', () => {
  it('stays the same kind when the person goes to another page: a new one makes the window read it again', async () => {
    expect((await kindsOverAStep()).size).toBe(1);
  });

  it('an ended login that blocks a ferret is a card; one nobody waits for is quiet and draws none', async () => {
    const list = await cards(
      client([row('A1', ENDED_BLOCKING_URGENCY), row('A2', ENDED_QUIET_URGENCY)], {
        A1: whole(),
        A2: whole({ raiseKey: 'logins.login-ended:codex-2:1', title: 'codex-2 needs signing in again' }),
      }),
    );
    expect(list.map(card => card.ask)).toEqual(['A1']);
    expect(list[0]).toMatchObject({ pending: true, raisedAsNotice: true, title: 'claude-4 needs signing in again' });
  });

  it('the sign-ins-end-soon request (no key) is a card whatever its urgency; reminders and other raisers are none', async () => {
    const list = await cards(
      client([row('A1', 3), row('A2', 2), row('A3', 3, { raiser: 'accounts' })], {
        A1: whole({ title: 'Sign-ins end soon', raiseKey: undefined }),
        A2: whole({ raiseKey: 'logins.reminder.token:claude-4:1' }),
        A3: whole({ raiseKey: undefined }),
      }),
    );
    expect(list.map(card => card.ask)).toEqual(['A1']);
    expect(list[0]?.raisedAsNotice).toBeUndefined();
  });

  it('reads the login out of the key (the last colon splits it) and the quiet rule out of the urgency', () => {
    expect(loginCardOf({ urgency: 2 }, 'logins.login-ended:claude-4:3')).toEqual({ kind: 'ended', login: 'claude-4' });
    expect(loginCardOf({ urgency: 1 }, 'logins.login-ended:claude-4:3')).toBeUndefined();
    expect(loginCardOf({ urgency: 3 }, 'logins.login-ended::3')).toBeUndefined();
    expect(loginCardOf({ urgency: 1 }, undefined)).toEqual({ kind: 'soon' });
  });

  it('skips a row it cannot read', () => {
    expect(loginRows({ rows: [row('A1', 2), { nonsense: 1 }, row('A2', 2, { raiser: 'mcp' })] })).toHaveLength(1);
  });

  it('draws the daemon words and one button, and nothing to type', async () => {
    const [card] = await cards(client([row('A1', 2)], { A1: whole() }));
    expect(card?.anywhere).toBe(true);
    const html = renderToStaticMarkup(card?.render({ onDone: () => undefined, onRefresh: () => undefined }) as never);
    // The window draws the title as the card's heading: the card says it once, never again.
    expect(html).not.toContain('claude-4 needs signing in again');
    expect(html).toContain('2 ferrets are waiting');
    expect(html.match(/<button/gu)).toHaveLength(1);
    expect(html).not.toMatch(/<(input|textarea|select)/u);
  });

  it('the button opens the login named by the key, the soon request opens the list, and each leaves the card', async () => {
    const calls: (string | undefined)[] = [];
    const list: readonly RequestCard[] = await cards(
      client([row('A1', 2), row('A2', 3)], { A1: whole(), A2: whole({ raiseKey: undefined }) }),
      login => calls.push(login),
    );
    for (const card of list) {
      const element = card.render({ onDone: () => calls.push('done'), onRefresh: () => undefined }) as ReactElement<{
        onOpen: () => void;
      }>;
      element.props.onOpen();
    }
    expect(calls).toEqual(['claude-4', 'done', undefined, 'done']);
  });

  it('a hiccup of the line is NOT "nothing is waiting": a failed list throws, so the window keeps what it last listed', async () => {
    const broke = {
      call: async (): Promise<unknown> => {
        throw new DaemonCallError(500, 'internal', 'the list broke');
      },
    };
    await expect(loginSignInKind(broke as never, () => undefined).list()).rejects.toThrow('the list broke');
  });

  it('one ask that cannot be read stands as a small card and hides no other; every read failing (the line is down) throws; an ask that is gone is left out', async () => {
    const wholes = { A1: whole() };
    const second = row('A2', 2);
    const listed = [row('A1', 2), second];
    const failing = {
      call: async (route: string, init?: { params?: { ask?: string } }): Promise<unknown> => {
        if (route === 'GET /v1/agenda/asks') return { rows: listed };
        if (init?.params?.ask === 'A1') return wholes.A1;
        throw new DaemonCallError(500, 'internal', 'the read broke');
      },
    };
    const partly = await loginSignInKind(failing as never, () => undefined).list();
    expect(partly.map(card => [card.ask, card.version])).toEqual([
      ['A1', expect.any(String)],
      ['A2', 'unread'],
    ]);
    // Even when EVERY read fails (one question, and it is the broken one) the way to its page stands: only the list itself failing throws.
    const only = await loginSignInKind(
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
    const gone = await loginSignInKind(client(listed, wholes) as never, () => undefined).list();
    expect(gone.map(card => card.ask)).toEqual(['A1']);
  });

  it('an ask of a shape this build cannot read stands as a small card, and the next one still draws: two asks, one strange = two cards', async () => {
    const listed = [row('A1', 2), row('A2', 2)];
    const list = await loginSignInKind(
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
    const [card] = await loginSignInKind(client([row('A1', 2)], { A1: whole() }) as never, () =>
      calls.push('open'),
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
