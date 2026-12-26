/** The parts of an ask list: one row, the unread pill, the Needs-you nav forms, and who draws an ask's own part. */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { agendaWords, badgeText, UnreadBadge } from '../../../../app/components/unread-badge.tsx';
import { AskRowView } from '../../../../app/features/agenda/ask-row.tsx';
import {
  type AskFrom,
  askFormFor,
  askFromOf,
  askRendererFor,
  raiserOf,
} from '../../../../app/features/agenda/ask-renderers.tsx';
import { NeedsYouGroup, NeedsYouRail, type NeedsYouRow } from '../../../../app/features/agenda/needs-you-nav.tsx';
import { pacificMoment } from '../../../../app/lib/ask-time.ts';
import { full, row } from '../../../support/app/ask-world.ts';
import { Shell } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const draw = async (element: ReactElement): Promise<HTMLElement> => {
  mounted = await mount(<Shell>{element}</Shell>);
  return mounted.container;
};

describe('one row', () => {
  const kinds = {
    task: 'To do',
    yesno: 'Yes or no',
    permission: 'Permission',
    choice: 'Choice',
    review: 'Review',
    notice: 'Notice',
    reply: 'Question',
    form: 'Form',
    input: 'Secure entry',
  } as const;

  it('says what kind of ask it is, in words, for every kind', async () => {
    for (const [type, words] of Object.entries(kinds)) {
      const root = await draw(<AskRowView from="Ms-1" onOpen={() => {}} row={row(1, { type: type as never })} />);
      expect(root.querySelector('.fy-ask-row__kind')?.textContent).toBe(words);
      await mounted?.unmount();
    }
  });

  it('draws the title, summary, who it is from and how old; a tap opens it with the board it belongs to', async () => {
    const opened: [string, string][] = [];
    const ask = row(4, {
      summary: 'Two options',
      from: 'ferret-9',
      at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    });
    const root = await draw(<AskRowView from="Ms-9" onOpen={(r, f) => void opened.push([r.id, f])} row={ask} />);
    expect(root.querySelector('.fy-ask-row__title')?.textContent).toBe('Ask 4');
    expect(root.querySelector('.fy-ask-row__summary')?.textContent).toBe('Two options');
    expect(root.querySelector('.fy-ask-row__from')?.textContent).toBe('Ms-9');
    expect(root.querySelector('.fy-ask-row__age')?.textContent).toBe('3h');
    expect(root.querySelector('li')?.getAttribute('data-urgency')).toBe('1');
    expect(root.querySelector('li')?.hasAttribute('data-held')).toBe(false);
    await interact(() => (root.querySelector('button') as HTMLButtonElement).click());
    expect(opened).toEqual([['A4', 'ferret-9']]);
  });

  it('leaves out the summary and the sender when it has none, and opens a machine’s own ask on the machine board', async () => {
    const opened: string[] = [];
    const own = row(5, { from: undefined, about: { kind: 'machine' } });
    const root = await draw(<AskRowView from={undefined} onOpen={(_r, f) => void opened.push(f)} row={own} />);
    expect(root.querySelector('.fy-ask-row__summary')).toBeNull();
    expect(root.querySelector('.fy-ask-row__from')).toBeNull();
    await interact(() => (root.querySelector('button') as HTMLButtonElement).click());
    expect(opened).toEqual(['machine-agenda']);
  });

  it('says when a snoozed ask comes back, in Pacific time, and marks a held row', async () => {
    const until = '2026-12-09T23:42:00.000Z';
    const root = await draw(
      <AskRowView from="Ms-1" held onOpen={() => {}} row={row(6, { waiting: 'snoozed', snoozedUntil: until })} />,
    );
    expect(root.querySelector('[data-row-state]')?.textContent).toBe(`Later, until ${pacificMoment(until)}`);
    expect(root.querySelector('li')?.hasAttribute('data-held')).toBe(true);
  });

  it('says no time for an ask that is put off with no end', async () => {
    const root = await draw(<AskRowView from="Ms-1" onOpen={() => {}} row={row(7, { waiting: 'snoozed' })} />);
    expect(root.querySelector('[data-row-state]')?.textContent).toBe('Later');
  });
});

describe('the unread pill', () => {
  it('caps at 99+ and says the count in words for a screen reader', async () => {
    expect(badgeText(7)).toBe('7');
    expect(badgeText(99)).toBe('99');
    expect(badgeText(100)).toBe('99+');
    expect(agendaWords(1)).toBe('1 open Inbox item');
    expect(agendaWords(3)).toBe('3 open Inbox items');
    const root = await draw(<UnreadBadge className="extra" count={120} />);
    const pill = root.querySelector('[data-unread-badge]');
    expect(pill?.getAttribute('data-count')).toBe('120');
    expect(pill?.classList.contains('extra')).toBe(true);
    expect(pill?.querySelector('[aria-hidden="true"]')?.textContent).toBe('99+');
    expect(pill?.querySelector('.sr-only')?.textContent).toBe('120 open Inbox items');
  });

  it('is silent to a screen reader where the surrounding link already names the count', async () => {
    const root = await draw(<UnreadBadge announce={false} count={2} />);
    expect(root.querySelector('.sr-only')).toBeNull();
  });
});

describe('the Needs-you nav', () => {
  const rows: NeedsYouRow[] = [
    {
      daemonId: 'd1',
      ferret: 'f1',
      name: 'Ms-1',
      ask: 'Pick one',
      count: 2,
      first: 'A1',
      onlyTells: false,
      latestAt: '2026-12-09T10:00:00.000Z',
      to: '/d/d1/agenda/f1/A1',
    },
    {
      daemonId: 'd2',
      ferret: 'f2',
      name: 'Ms-2',
      ask: 'Approve',
      count: 1,
      first: 'A9',
      onlyTells: false,
      latestAt: '2026-12-09T09:00:00.000Z',
      to: '/d/d2/agenda/f2/A9',
      machine: 'Laptop',
    },
  ];
  const active = (r: NeedsYouRow): boolean => r.ferret === 'f2';

  it('the column form lists a way in per ferret: what was asked, how many, and where it opens', async () => {
    const went: string[] = [];
    const root = await draw(<NeedsYouGroup isActive={active} onNavigate={to => void went.push(to)} rows={rows} />);
    expect(root.querySelector('.fy-sbar__project')?.textContent).toBe('Needs you2');
    const links = [...root.querySelectorAll('[data-sbar-needs-you]')];
    expect(links.map(l => l.getAttribute('data-sbar-needs-you'))).toEqual(['f1', 'f2']);
    expect(links[0]?.querySelector('.fy-sbar__ask')?.textContent).toBe('! Pick one');
    expect(links[0]?.querySelector('.fy-sbar__machine')).toBeNull();
    expect(links[1]?.querySelector('.fy-sbar__machine')?.textContent).toBe('Laptop');
    expect(links[0]?.hasAttribute('aria-current')).toBe(false);
    expect(links[1]?.getAttribute('aria-current')).toBe('page');
    await interact(() => (links[0] as HTMLElement).click());
    expect(went).toEqual(['/d/d1/agenda/f1/A1']);
  });

  it('the rail form is one labelled icon per ferret, with the count as a dot', async () => {
    const went: string[] = [];
    const root = await draw(<NeedsYouRail isActive={active} onNavigate={to => void went.push(to)} rows={rows} />);
    const links = [...root.querySelectorAll('[data-sbar-needs-you]')];
    expect(links.map(l => l.getAttribute('aria-label'))).toEqual([
      'Ms-1 — 2 open Inbox items',
      'Ms-2 — 1 open Inbox item',
    ]);
    expect(links[1]?.getAttribute('aria-current')).toBe('page');
    expect(links[0]?.hasAttribute('aria-current')).toBe(false);
    expect(links[0]?.querySelector('.fy-unread-badge--dot .sr-only')).toBeNull();
    await interact(() => (links[1] as HTMLElement).click());
    expect(went).toEqual(['/d/d2/agenda/f2/A9']);
  });

  it('the rail form has one more icon for a machine with more than was read', async () => {
    const went: string[] = [];
    const more = [
      { daemonId: 'd1', to: '/d/d1/agenda' },
      { daemonId: 'd2', to: '/d/d2/agenda', machine: 'Laptop' },
    ];
    const root = await draw(
      <NeedsYouRail isActive={active} more={more} onNavigate={to => void went.push(to)} rows={[]} />,
    );
    const links = [...root.querySelectorAll('[data-sbar-needs-more]')];
    expect(links.map(l => l.getAttribute('aria-label'))).toEqual(['More in the Agenda', 'More in the Agenda: Laptop']);
    await interact(() => (links[1] as HTMLElement).click());
    expect(went).toEqual(['/d/d2/agenda']);
  });

  it('draw nothing when nobody waits', async () => {
    const root = await draw(
      <>
        <NeedsYouGroup isActive={active} onNavigate={() => {}} rows={[]} />
        <NeedsYouRail isActive={active} onNavigate={() => {}} rows={[]} />
      </>,
    );
    expect(root.innerHTML).toBe('');
  });
});

describe('who draws an ask’s own part', () => {
  const REQUEST = 'a'.repeat(32);
  const from = { ferret: 'f1', ferretName: 'Ms-1' };

  it('is decided by the RAISER, never by the raise key', () => {
    const lookalike = { ...full(1), raiseKey: 'accounts.plan:P1', type: 'task' as const };
    expect(raiserOf(lookalike)).toBeUndefined();
    expect(askRendererFor(lookalike, from)).toBeUndefined();
    expect(askRendererFor({ ...lookalike, raiser: 'somebody-else' }, from)).toBeUndefined();
    const approved = askRendererFor({ ...lookalike, raiseKey: 'anything', raiser: 'accounts' }, from);
    expect(approved?.key).toBe('ask:sign-in-approval');
    expect(approved?.slot).toBe('plan');
  });

  it('hands the renderer the raise key as DATA, with the ask’s id, words and who it is from', () => {
    const ask = { ...full(2, { context: 'Because', projectId: 'p1' } as never), raiseKey: 'k:1', raiser: 'accounts' };
    const drawn = askRendererFor(ask, { ...from, projectId: 'p1' });
    expect(drawn?.value).toEqual({
      ask: 'A2',
      ref: { kind: 'ask' },
      raiseKey: 'k:1',
      subject: 'Ask 2',
      why: 'Why 2',
      context: 'Because',
      ferret: 'f1',
      ferretName: 'Ms-1',
      projectId: 'p1',
    });
  });

  it('hands the input renderer the ask’s own id, so the host finds its request when the raise key names none', () => {
    const input = { ...full(7, { type: 'input' } as never), raiseKey: 'vault.input:nope', raiser: 'vault' };
    expect(askRendererFor(input, from)?.value.ask).toBe('A7');
    expect(askRendererFor({ ...input, type: 'task' }, from)).toBeUndefined();
  });

  it('leaves out the words an ask does not have, and says an empty raise key when it has none', () => {
    const bare = { title: 'T', type: 'task' as const, raiser: 'accounts' } as Parameters<typeof askRendererFor>[0];
    expect(askRendererFor(bare, from)?.value).toEqual({
      ref: { kind: 'ask' },
      raiseKey: '',
      subject: 'T',
      ferret: 'f1',
      ferretName: 'Ms-1',
    });
  });

  it('gives an input ask to Vault’s input form with the request id its key ends with', () => {
    const input = { ...full(3), type: 'input' as const, raiser: 'vault', raiseKey: `vault.input:${REQUEST}` };
    const drawn = askRendererFor(input, from);
    expect(drawn?.key).toBe('ask:input');
    expect(drawn?.slot).toBe('input');
    expect(drawn?.value.ref).toEqual({ kind: 'input', request: REQUEST });
    // A key that is not that shape names no request: the form is still Vault's, with no id to route by.
    for (const raiseKey of ['vault.input:short', 'other:' + REQUEST, undefined])
      expect(askRendererFor({ ...input, raiseKey } as never, from)?.value.ref).toEqual({ kind: 'input' });
  });

  it('draws Vault’s input form for a real Vault ask: raised about a ferret, with no from', () => {
    const vault = {
      ...full(8, { type: 'input', from: undefined, about: { kind: 'ferret', ref: 'f1' } } as never),
      raiser: 'vault',
      raiseKey: `vault.input:${REQUEST}`,
    };
    const names = new Map([['f1', { callsign: 'Ms-1' }]]);
    const named = askFromOf(vault, names);
    expect(named).toEqual({ ferret: 'f1', ferretName: 'Ms-1' });
    const drawn = askFormFor('d1', vault, named as AskFrom);
    const element = drawn.inputForm as ReactElement<{ rendererKey: string; value: { ferret: string; ask: string } }>;
    expect(element.props.rendererKey).toBe('ask:input');
    expect(element.props.value.ferret).toBe('f1');
    expect(element.props.value.ask).toBe('A8');
    // A machine’s own ask names no ferret: nobody draws a ferret’s part for it.
    expect(askFromOf(full(9, { from: undefined, about: { kind: 'machine' } } as never), names)).toBeUndefined();
    expect(askFromOf(full(9, { from: 'f2' }), names)).toEqual({ ferret: 'f2', ferretName: 'F2' });
  });

  it('draws MCP’s repository-files approval in the plan slot (replacing Approve/Reject), the evening list as details, and nothing for its other asks', () => {
    const repo = { ...full(10), raiser: 'mcp', raiseKey: 'mcp.repo-files:' + 'a'.repeat(24) };
    const drawn = askRendererFor(repo, from);
    expect(drawn?.key).toBe('ask:overnight-sign-ins');
    expect(drawn?.slot).toBe('plan');
    const forms = askFormFor('d1', repo, from);
    expect(forms.details).toBeUndefined();
    expect((forms.planForm as ReactElement<{ rendererKey: string }>).props.rendererKey).toBe('ask:overnight-sign-ins');
    const evening = askFormFor('d1', { ...full(11), raiser: 'mcp', raiseKey: 'mcp.evening:2026-12-23' }, from);
    expect(evening.planForm).toBeUndefined();
    expect(evening.details).toBeDefined();
    // "Sign in again" has no card: its own words (where to sign in) are the page's to draw.
    expect(askRendererFor({ ...full(12), raiser: 'mcp', raiseKey: 'mcp.sign-in:example:1' }, from)).toBeUndefined();
    // The raiser still decides: another plugin's ask with that key gets no MCP slot.
    expect(askRendererFor({ ...repo, raiser: 'vault' }, from)).toBeUndefined();
    expect(askRendererFor({ ...repo, raiser: undefined }, from)).toBeUndefined();
  });

  it('draws Loops’ card in the plan slot for its watch and stopped-loop items only; every other Loops key keeps the ordinary buttons', () => {
    for (const raiseKey of ['loops.watch:F12:' + 'a'.repeat(64), 'loops.held:F12:g1:3']) {
      const item = { ...full(20), raiser: 'loops', raiseKey };
      const drawn = askRendererFor(item, from);
      expect(drawn?.key).toBe('ask:loops');
      expect(drawn?.slot).toBe('plan');
      expect((askFormFor('d1', item, from).planForm as ReactElement<{ rendererKey: string }>).props.rendererKey).toBe(
        'ask:loops',
      );
    }
    // an old trip item, a closed-watch note or any other key of Loops: no card, so the buttons stay
    for (const raiseKey of ['loops.trip:F12:g1:3', 'loops.watch-closed:F12:x:1', 'loops.other:1'])
      expect(askRendererFor({ ...full(21), raiser: 'loops', raiseKey }, from)).toBeUndefined();
    // the raiser still decides
    expect(askRendererFor({ ...full(22), raiser: 'vault', raiseKey: 'loops.held:F12:g1:3' }, from)).toBeUndefined();
  });

  it('draws nothing for a Vault ask of another kind', () => {
    expect(askRendererFor({ ...full(4), type: 'task' as const, raiser: 'vault' }, from)).toBeUndefined();
  });

  it('mounts the owner’s renderer in the plan slot or the input slot, and nothing for any other ask', () => {
    const plan = askFormFor('d1', { ...full(5), raiser: 'accounts', raiseKey: 'k' }, from);
    expect(plan.inputForm).toBeUndefined();
    const element = plan.planForm as ReactElement<{ daemon: string; rendererKey: string; value: { raiseKey: string } }>;
    expect(element.props.daemon).toBe('d1');
    expect(element.props.rendererKey).toBe('ask:sign-in-approval');
    expect(element.props.value.raiseKey).toBe('k');
    const input = askFormFor(
      'd1',
      { ...full(6), type: 'input', raiser: 'vault', raiseKey: `vault.input:${REQUEST}` },
      from,
    );
    expect(input.planForm).toBeUndefined();
    expect((input.inputForm as ReactElement<{ rendererKey: string }>).props.rendererKey).toBe('ask:input');
    expect(askFormFor('d1', full(7), from)).toEqual({});
  });
});

describe('a row whose summary is its title', () => {
  it('says the title once (an item that leaves out about and need has the title as its stand-in)', async () => {
    const root = await draw(
      <AskRowView
        from="Ms-1"
        onOpen={() => {}}
        row={row(7, { title: 'Water the ferns', summary: 'Water the ferns' })}
      />,
    );
    expect(root.querySelector('.fy-ask-row__title')?.textContent).toBe('Water the ferns');
    expect(root.querySelector('.fy-ask-row__summary')).toBeNull();
  });

  it('still shows a summary that says something else', async () => {
    const root = await draw(
      <AskRowView from="Ms-1" onOpen={() => {}} row={row(8, { title: 'Water the ferns', summary: 'Two cups each' })} />,
    );
    expect(root.querySelector('.fy-ask-row__summary')?.textContent).toBe('Two cups each');
  });
});
