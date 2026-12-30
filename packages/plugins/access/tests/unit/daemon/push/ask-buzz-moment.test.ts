import { describe, expect, test } from 'bun:test';
import {
  askBuzzKey,
  askBuzzKind,
  askBuzzWords,
  type BuzzableAsk,
  raisedSince,
} from '../../../../daemon/lib/push/ask-buzz-moment.ts';

const ask = (extra: Partial<BuzzableAsk> = {}): BuzzableAsk => ({
  id: 'A7' as BuzzableAsk['id'],
  title: 'Pick a colour',
  state: 'open',
  waiting: 'owner',
  type: 'task',
  urgency: 1,
  about: { kind: 'machine' },
  raisedBy: 'daemon',
  ...extra,
});

describe('which asks buzz the phone by themselves', () => {
  test("a card ask (about a task, not a ferret's own) is a card-ask moment", () => {
    expect(askBuzzKind(ask({ about: { kind: 'task', ref: 'F3' } }))).toBe('card-ask');
    expect(askBuzzKind(ask({ about: { kind: 'task', ref: 'F3' }, raisedBy: 'agent', from: 'f1' }))).toBeUndefined();
  });

  test('a notice buzzes from urgency 2 up, and a quieter one does not', () => {
    expect(askBuzzKind(ask({ type: 'notice', urgency: 2 }))).toBe('notice');
    expect(askBuzzKind(ask({ type: 'notice', urgency: 3 }))).toBe('notice');
    expect(askBuzzKind(ask({ type: 'notice', urgency: 1 }))).toBeUndefined();
  });

  test('so does a line the program itself puts up on the Agenda, and never an item of a ferret by its weight', () => {
    expect(askBuzzKind(ask({ type: 'agenda', urgency: 2 }))).toBe('notice');
    expect(askBuzzKind(ask({ type: 'agenda', urgency: 1 }))).toBeUndefined();
    expect(askBuzzKind(ask({ type: 'agenda', urgency: 3, raisedBy: 'agent', from: 'f1' }))).toBeUndefined();
    // A Request weighs as much; it has its own ways to the phone.
    for (const urgency of [2, 3]) expect(askBuzzKind(ask({ type: 'agenda', urgency, request: 'own' }))).toBeUndefined();
  });

  test('an ordinary ask, a closed one, a snoozed one and one resting on its ferret never do', () => {
    expect(askBuzzKind(ask())).toBeUndefined();
    expect(askBuzzKind(ask({ type: 'notice', urgency: 3, state: 'answered' }))).toBeUndefined();
    expect(askBuzzKind(ask({ type: 'notice', urgency: 3, waiting: 'snoozed' }))).toBeUndefined();
    expect(askBuzzKind(ask({ type: 'notice', urgency: 3, waiting: 'ferret' }))).toBeUndefined();
  });

  test('a decision about a task is a task’s question, though it is stored about the machine', () => {
    const decision = { agendaOn: true };
    expect(askBuzzKind(ask({ type: 'agenda', decision }))).toBe('card-ask');
    expect(askBuzzKind(ask({ type: 'agenda' }))).toBeUndefined();
    expect(askBuzzKind(ask({ type: 'agenda', decision, waiting: 'snoozed' }))).toBeUndefined();
  });

  test('an ask counts as new from the moment the daemon started', () => {
    const started = '2026-12-25T21:00:00.000Z';
    expect(raisedSince({ at: '2026-12-25T21:00:00.000Z' as never }, started)).toBe(true);
    expect(raisedSince({ at: '2026-12-25T20:59:59.999Z' as never }, started)).toBe(false);
  });

  test('its ledger key is the machine-wide id', () => {
    expect(askBuzzKey('A7')).toBe('ask:A7');
  });
});

describe('what the buzz says and where a tap opens', () => {
  test("a ferret's ask opens that ferret's chat at the ask", () => {
    expect(askBuzzWords(ask({ about: { kind: 'ferret', ref: 'f1' } }))).toEqual({
      tag: 'agenda-f1:A7',
      title: 'Pick a colour',
      body: 'Pick a colour',
      kind: 'agenda',
      url: '/ferrets/f1/chat?ask=A7',
    });
  });

  test('a Request opens the Requests modal on the machine’s home, not the ferret’s chat', () => {
    expect(askBuzzWords(ask({ type: 'input', about: { kind: 'ferret', ref: 'f1' } })).url).toBe('/?ask=A7');
  });

  test('W0-5 a Request says only "A ferret needs your approval": nothing of its title, a request kind, a tap to the modal', () => {
    const words = {
      tag: 'agenda-f1:A7',
      title: 'A ferret needs your approval',
      body: 'Tap to open it in Ferretry.',
      kind: 'request' as const,
      url: '/?ask=A7',
    };
    const about = { kind: 'ferret', ref: 'f1' } as const;
    // an input card, an Accounts approval card (a notice under `accounts.`) and a Vault one by key alone
    expect(askBuzzWords(ask({ type: 'input', about, title: 'Code for ClickUp (a@gmail.com): 123456' }))).toEqual(words);
    expect(
      askBuzzWords(ask({ type: 'notice', about, raiseKey: 'accounts.phone-approval:pa_0123456789abcdef01234567' })),
    ).toEqual(words);
    expect(askBuzzWords(ask({ type: 'task', about, raiseKey: 'vault.input:0123' }))).toEqual(words);
    // any other key keeps its own words
    expect(askBuzzWords(ask({ about, raiseKey: 'warden.nudge:1' })).title).toBe('Pick a colour');
  });

  test("an ask raised by a ferret about something else still opens that ferret's chat", () => {
    expect(askBuzzWords(ask({ raisedBy: 'agent', from: 'f2' })).url).toBe('/ferrets/f2/chat?ask=A7');
  });

  test('a decision says its title alone, and opens where its buttons are', () => {
    const plan = (decision: BuzzableAsk['decision']) =>
      askBuzzWords(ask({ type: 'agenda', title: 'Approve the plan: Garden badge', decision }));
    expect(plan({ ferret: 'f1', agendaOn: true })).toEqual({
      tag: 'agenda-:A7',
      title: 'Approve the plan: Garden badge',
      body: 'Approve the plan: Garden badge',
      kind: 'agenda',
      url: '/agenda?ask=A7',
    });
    expect(plan({ ferret: 'f1', agendaOn: false }).url).toBe('/ferrets/f1/chat?ask=A7');
    expect(plan({ agendaOn: false }).url).toBe('/?ask=A7');
    // It is about its ferret now; its line is named as it was before, so one that stands on a phone already still goes when it is read.
    const decision = { ferret: 'f1', agendaOn: true };
    expect(askBuzzWords(ask({ type: 'agenda', about: { kind: 'ferret', ref: 'f1' }, decision }))).toMatchObject({
      tag: 'agenda-:A7',
      url: '/agenda?ask=A7',
    });
  });

  test('a machine notice has no chat: it opens the Agenda page at the ask', () => {
    expect(askBuzzWords(ask({ type: 'notice' })).url).toBe('/agenda?ask=A7');
  });
});
