/**
 * WHICH ANSWER COUNTS: a closed form says, under each question, what the machine took ("…"), as a long form's section does.
 * Made-up content.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.localStorage.clear();
});

const FIELDS = [
  { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
  { id: 'alerts', type: 'many', label: 'Which alerts?', options: [{ label: 'Page' }, { label: 'Mail' }] },
  { id: 'note', type: 'text', label: 'Anything else?' },
  { id: 'size', type: 'text', label: 'Which size?' },
];
const round = (state: 'open' | 'answered', values?: Record<string, unknown>, page?: Record<string, unknown>) => ({
  id: 'A9',
  etag: state === 'open' ? 'etag-1' : 'etag-2',
  state,
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'Night settings',
    topic: 'A7',
    premise: 'The night job needs your settings.',
    context: '',
    whereWeAre: 'Waiting for the form.',
    links: { tasks: [], artifacts: [] },
    rounds: [
      {
        action: { type: 'form', fields: FIELDS },
        ...(values === undefined
          ? {}
          : { reply: { at: '2026-12-24T01:00:00.000Z', by: 'host', answer: { effect: 'answer', values } } }),
      },
    ],
  },
  action: { type: 'form', fields: FIELDS },
  ...(page === undefined ? {} : { page }),
});
const load = async (agenda: unknown, state: 'open' | 'answered'): Promise<HTMLElement> => {
  const world = askWorld();
  world.daemon.asks.A9 = full(9, {
    type: 'agenda',
    state,
    from: undefined,
    about: { kind: 'machine' },
    raiser: 'board',
  });
  world.daemon.agendas.A9 = agenda;
  const table = tableOf(world);
  mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
  await spin(20);
  return mounted.container;
};
const given = (root: ParentNode): string[] =>
  [...root.querySelectorAll('[data-ask-given-line]')].map(each => each.textContent ?? '');

describe('which answer counts, on a closed form', () => {
  it('says what the machine took under each question: a pick, a list, a text; a question nobody answered says nothing', async () => {
    const root = await load(
      round('answered', { region: 'EU', alerts: ['Page', 'Mail'], note: '  fine  ' }),
      'answered',
    );
    expect(given(root)).toEqual(['Which region?EU', 'Which alerts?Page, Mail', 'Anything else?fine']);
  });

  it('is not drawn for an open form, for a closed one that carries no values, or for a long form (its sections say it)', async () => {
    expect(given(await load(round('open'), 'open'))).toEqual([]);
    await mounted?.unmount();
    expect(given(await load(round('answered'), 'answered'))).toEqual([]);
    await mounted?.unmount();
    const page = { type: 'long-form', need: 'x', leftOut: [], tabs: [], sections: [], ticks: { round: 1, done: {} } };
    expect(given(await load(round('answered', { region: 'EU' }, page), 'answered'))).toEqual([]);
  });

  it('is not drawn while the ask is closed but its round still reads open (a moment, not an end)', async () => {
    expect(given(await load(round('open', { region: 'EU' }), 'answered'))).toEqual([]);
  });
});

describe('which answer counts: words, never ids', () => {
  it('shows the option LABEL when the machine kept the option id; an empty list says nothing', async () => {
    const fields = [
      {
        id: 'region',
        type: 'one',
        label: 'Which region?',
        options: [
          { id: 'eu', label: 'Europe' },
          { id: 'us', label: 'America' },
        ],
      },
      {
        id: 'alerts',
        type: 'many',
        label: 'Which alerts?',
        options: [
          { id: 'p', label: 'Page' },
          { id: 'm', label: 'Mail' },
        ],
      },
      { id: 'note', type: 'text', label: 'Anything else?' },
    ];
    const agenda = round('answered', { region: 'eu', alerts: ['p', 'm'], note: '' });
    (agenda.agenda.rounds[0] as { action: { fields: unknown } }).action.fields = fields;
    (agenda as { action: { fields: unknown } }).action.fields = fields;
    const root = await load(agenda, 'answered');
    expect(given(root)).toEqual(['Which region?Europe', 'Which alerts?Page, Mail']);
  });
});

describe('who answered, on a closed short form', () => {
  const by = async (
    who: string,
  ): Promise<{ readonly name: string; readonly who: string; readonly lines: string[] }> => {
    const agenda = round('answered', { region: 'EU' });
    (agenda.agenda.rounds[0] as { reply: { by?: string } }).reply.by = who;
    const root = await load(agenda, 'answered');
    const seen = {
      name: root.querySelector('[data-ask-part="yours"] h2')?.textContent ?? '',
      who: root.querySelector('.fy-your-answer__who')?.textContent ?? '',
      lines: given(root),
    };
    await mounted?.unmount();
    return seen;
  };

  it('"Your answer" only for the owner; a lead ferret or anybody else is "The answer", with "Answered for you" beside the time while no name is known', async () => {
    for (const owner of ['host', 'device:d1']) {
      const seen = await by(owner);
      expect([seen.name, seen.who, seen.lines]).toEqual(['Your answer', '', ['Which region?EU']]);
    }
    const lead = await by('f-1');
    expect([lead.name, lead.who, lead.lines]).toEqual(['The answer', 'Answered for you', ['Which region?EU']]);
  });

  it('an input item never draws a round value, even if the agenda behind it holds one', async () => {
    const world = askWorld();
    world.daemon.asks.A9 = full(9, {
      type: 'input',
      state: 'answered',
      from: undefined,
      about: { kind: 'machine' },
      raiser: 'board',
    });
    world.daemon.agendas.A9 = round('answered', { region: 'EU' });
    const table = tableOf(world);
    mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
    await spin(20);
    expect(given(mounted.container)).toEqual([]);
  });
});

describe('which answer counts, never for a plugin card', () => {
  it('a card that stays the plugin’s own when closed (MCP’s evening list) shows no "You answered", even if the agenda behind it holds a round value', async () => {
    const world = askWorld();
    world.daemon.asks.A9 = full(9, {
      type: 'agenda',
      state: 'answered',
      raiser: 'mcp',
      raiseKey: 'mcp.evening:2026-12-17',
    });
    world.daemon.agendas.A9 = round('answered', { region: 'EU' });
    const table = tableOf(world);
    mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
    await spin(20);
    expect(given(mounted.container)).toEqual([]);
  });
});
