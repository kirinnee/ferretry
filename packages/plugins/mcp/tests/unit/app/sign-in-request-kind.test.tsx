/**
 * "Sign in again: <server>" in the Requests window: MCP's kind lists only this plugin's own open Request by its raise key, draws the
 * daemon's own words and ONE button that opens the Sign-ins page, and never a field to type into. A machine with no Agenda lists nothing.
 */
import { describe, expect, it } from 'bun:test';
import type { RequestCard, RequestKind } from '@ferretry/app';
import { DaemonCallError, useOptionalRouter, useRequestKinds } from '@ferretry/app';
import { interact, mount, RouterProvider } from '@ferretry/app/testing';
import { renderToStaticMarkup } from 'react-dom/server';
import { isValidElement, type ReactElement } from 'react';
import {
  mcpRows,
  mcpSignInKind,
  McpSignInRequestSource,
} from '../../../app/features/sign-in-request/sign-in-request-kind.tsx';

const AT = '2026-12-28T20:00:00.000Z';
const KEY = 'mcp.sign-in:abc:def:1';

const whole = (over: Record<string, unknown> = {}) => ({
  title: 'Sign in again: Linear',
  why: 'Linear refused to renew its sign-in. Sign in again; your other tools keep working.',
  raiseKey: KEY,
  state: 'open',
  version: 3,
  ...over,
});

/** A client that answers the Agenda's list with `rows` and each whole ask by its id; `down` makes the list fail (Agenda off). */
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

const cards = async (c: ReturnType<typeof client>): Promise<readonly RequestCard[]> =>
  await mcpSignInKind(c as never, () => undefined).list();

/** The kinds the window saw over one step to another page. */
const kindsOverAStep = async (): Promise<ReadonlySet<RequestKind>> => {
  const seen = new Set<RequestKind>();
  let step: ((to: string) => void) | undefined;
  const machine = client([], {}) as never;
  function Window() {
    step = useOptionalRouter()?.navigate;
    const kinds = useRequestKinds('m');
    for (const kind of kinds) seen.add(kind);
    return <McpSignInRequestSource client={machine} daemon="m" />;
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

describe('MCP sign-in Requests in the window', () => {
  it('stays the same kind when the person goes to another page: a new one makes the window read it again', async () => {
    expect((await kindsOverAStep()).size).toBe(1);
  });

  it('lists its own open Requests by key (sign in again AND sign in tonight, both marked Requests by the table); every other row stays on its page', async () => {
    const list = await cards(
      client(
        [
          { id: 'A1', raiser: 'mcp', at: AT },
          { id: 'A2', raiser: 'mcp', at: AT },
          { id: 'A3', raiser: 'accounts', at: AT },
          { id: 'A4', raiser: 'mcp', at: AT },
          { id: 'A5', raiser: 'mcp', at: AT },
        ],
        {
          A1: whole(),
          A2: whole({ raiseKey: 'mcp.evening:2026-12-28', title: 'Sign in tonight' }),
          A3: whole(),
          A4: whole({ state: 'answered' }),
          A5: whole({ raiseKey: 'mcp.repo-files:abc' }),
        },
      ),
    );
    // A5 is the approval of a repository's files: it has its own card (below), no other row of any other plugin does.
    expect(list.map(card => card.ask)).toEqual(['A1', 'A2', 'A5']);
    expect(list[0]).toMatchObject({ pending: true, title: 'Sign in again: Linear', version: '3' });
  });

  it('reads rows by raiser and skips one it cannot read', () => {
    expect(mcpRows({ rows: [{ id: 'A1', raiser: 'mcp', at: AT }, { nonsense: true }, { id: 'A2', at: AT }] })).toEqual([
      { id: 'A1', at: AT },
    ]);
  });

  it('draws the daemon words and one button, and nothing to type', async () => {
    const [card] = await cards(client([{ id: 'A1', raiser: 'mcp', at: AT }], { A1: whole() }));
    expect(card?.anywhere).toBe(true);
    const html = renderToStaticMarkup(card?.render({ onDone: () => undefined, onRefresh: () => undefined }) as never);
    // The window draws the title as the card's heading: the card says it once, never again.
    expect(html).not.toContain('Sign in again: Linear');
    expect(html).toContain('refused to renew');
    expect(html.match(/<button/gu)).toHaveLength(1);
    expect(html).not.toMatch(/<(input|textarea|select)/u);
  });

  it('the one button opens the page where the sign-in is and then leaves the card', async () => {
    const calls: string[] = [];
    const kind = mcpSignInKind(client([{ id: 'A1', raiser: 'mcp', at: AT }], { A1: whole() }) as never, () =>
      calls.push('open'),
    );
    const [card] = await kind.list();
    const element = card?.render({ onDone: () => calls.push('done'), onRefresh: () => undefined }) as ReactElement<{
      onOpen: () => void;
    }>;
    expect(isValidElement(element)).toBe(true);
    element.props.onOpen();
    expect(calls).toEqual(['open', 'done']);
  });

  it('a hiccup of the line is NOT "nothing is waiting": a failed list throws, so the window keeps what it last listed', async () => {
    const broke = {
      call: async (): Promise<unknown> => {
        throw new DaemonCallError(500, 'internal', 'the list broke');
      },
    };
    await expect(mcpSignInKind(broke as never, () => undefined).list()).rejects.toThrow('the list broke');
  });

  it('one ask that cannot be read stands as a small card and hides no other; every read failing (the line is down) throws; an ask that is gone is left out', async () => {
    const wholes = { A1: whole() };
    const second = { id: 'A2', raiser: 'mcp', at: AT };
    const listed = [{ id: 'A1', raiser: 'mcp', at: AT }, second];
    const failing = {
      call: async (route: string, init?: { params?: { ask?: string } }): Promise<unknown> => {
        if (route === 'GET /v1/agenda/asks') return { rows: listed };
        if (init?.params?.ask === 'A1') return wholes.A1;
        throw new DaemonCallError(500, 'internal', 'the read broke');
      },
    };
    const partly = await mcpSignInKind(failing as never, () => undefined).list();
    expect(partly.map(card => [card.ask, card.version])).toEqual([
      ['A1', expect.any(String)],
      ['A2', 'unread'],
    ]);
    // Even when EVERY read fails (one question, and it is the broken one) the way to its page stands: only the list itself failing throws.
    const only = await mcpSignInKind(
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
    const gone = await mcpSignInKind(client(listed, wholes) as never, () => undefined).list();
    expect(gone.map(card => card.ask)).toEqual(['A1']);
  });

  it('an ask of a shape this build cannot read stands as a small card, and the next one still draws: two asks, one strange = two cards', async () => {
    const listed = [
      { id: 'A1', raiser: 'mcp', at: AT },
      { id: 'A2', raiser: 'mcp', at: AT },
    ];
    const list = await mcpSignInKind(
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
    const [card] = await mcpSignInKind(client([{ id: 'A1', raiser: 'mcp', at: AT }], { A1: whole() }) as never, () =>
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

  it("the approval of a repository's files has a card of the daemon's words and ONE button to its item; it approves nothing and stays out of a chat", async () => {
    const opened: string[] = [];
    const calls: string[] = [];
    const wholeFiles = whole({
      raiseKey: 'mcp.repo-files:abc123',
      title: "Approve this repository's files",
      why: 'Amber 1 cannot start until you have looked at the files of its repository.',
    });
    const [card] = await mcpSignInKind(
      client([{ id: 'A7', raiser: 'mcp', at: AT }], { A7: wholeFiles }) as never,
      () => calls.push('settings'),
      path => opened.push(path),
    ).list();
    if (card === undefined) throw new Error('no card');
    expect(card.anywhere).toBeUndefined();
    expect(card).toMatchObject({ ask: 'A7', pending: true, title: "Approve this repository's files" });
    const element = card.render({
      onDone: () => calls.push('done'),
      onRefresh: () => undefined,
      later: () => calls.push('later'),
    });
    const html = renderToStaticMarkup(element as never);
    expect(html).toContain('looked at the files');
    expect(html).toContain('Review the files');
    expect(html.match(/<button/gu)).toHaveLength(1);
    expect(html).not.toMatch(/<(input|textarea|select)/u);
    (element as ReactElement<{ onOpen: () => void }>).props.onOpen();
    // The button goes to the Agenda page that opens THIS ask's item (never the ferret's chat, which opens no item in a running app, and never the sign-ins page), and puts the window off like Open does.
    expect(opened).toEqual(['/agenda?ask=A7']);
    expect(calls).toEqual(['later']);
  });

  it('lists nothing when Agenda is off', async () => {
    expect(await cards(client([], {}, true))).toEqual([]);
  });
});
