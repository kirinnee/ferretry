/**
 * "Sign in again: <server>" in the Requests window: MCP's kind lists only this plugin's own open Request by its raise key, draws the
 * daemon's own words and ONE button that opens the Sign-ins page, and never a field to type into. A machine with no Agenda lists nothing.
 */
import { describe, expect, it } from 'bun:test';
import type { RequestCard } from '@ferretry/app';
import { renderToStaticMarkup } from 'react-dom/server';
import { isValidElement, type ReactElement } from 'react';
import { mcpRows, mcpSignInKind } from '../../../app/features/sign-in-request/sign-in-request-kind.tsx';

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
      if (down) throw new Error('plugin paused');
      return { rows };
    }
    const found = wholes[init?.params?.ask ?? ''];
    if (found === undefined) throw new Error('not found');
    return found;
  },
});

const cards = async (c: ReturnType<typeof client>): Promise<readonly RequestCard[]> =>
  await mcpSignInKind(c as never, () => undefined).list();

describe('MCP sign-in Requests in the window', () => {
  it('lists only its own open Request by key; every other row stays on its page', async () => {
    const list = await cards(
      client(
        [
          { id: 'A1', raiser: 'mcp', at: AT },
          { id: 'A2', raiser: 'mcp', at: AT },
          { id: 'A3', raiser: 'accounts', at: AT },
          { id: 'A4', raiser: 'mcp', at: AT },
        ],
        {
          A1: whole(),
          A2: whole({ raiseKey: 'mcp.evening:2026-12-28' }),
          A3: whole(),
          A4: whole({ state: 'answered' }),
        },
      ),
    );
    expect(list.map(card => card.ask)).toEqual(['A1']);
    expect(list[0]).toMatchObject({ pending: true, title: 'Sign in again: Linear', version: '3' });
  });

  it('reads rows by raiser and skips one it cannot read', () => {
    expect(mcpRows({ rows: [{ id: 'A1', raiser: 'mcp', at: AT }, { nonsense: true }, { id: 'A2', at: AT }] })).toEqual([
      { id: 'A1', at: AT },
    ]);
  });

  it('draws the daemon words and one button, and nothing to type', async () => {
    const [card] = await cards(client([{ id: 'A1', raiser: 'mcp', at: AT }], { A1: whole() }));
    const html = renderToStaticMarkup(card?.render({ onDone: () => undefined, onRefresh: () => undefined }) as never);
    expect(html).toContain('Sign in again: Linear');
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

  it('lists nothing when Agenda is off', async () => {
    expect(await cards(client([], {}, true))).toEqual([]);
  });
});
