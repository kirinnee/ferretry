/**
 * THE CONTRACT'S SMALL SEAMS (G1): the shape guards a provided app hook must pass, the slot-props guard, and the fake
 * `AgendaApi`'s machine agenda: each answers what a shell hands it, never throws on a value of the wrong shape.
 */
import { describe, expect, test } from 'bun:test';
import {
  AGENDA_APP_HOOKS,
  AGENDA_CONVERSATION_SLOT,
  isAgendaConversationSlotProps,
  isAgendaItemOpened,
  isAgendaLaneProposal,
  isAgendaTaskAnswer,
  isAgendaTaskReference,
} from '../../contract/index.ts';
import { DaemonAgendaSchema } from '../../contract/index.ts';
import { fakeAgenda } from '../../contract/testing/index.ts';

const noop = (): void => undefined;
const shapes = {
  answer: { subscribe: noop, watch: noop, card: noop, done: noop, start: noop, drop: noop },
  lane: { editorFor: noop },
  reference: { subscribe: noop, watch: noop, proves: noop, href: noop },
};

describe('the app hook guards', () => {
  test('each accepts exactly the value that has every function of its shape', () => {
    expect(isAgendaTaskAnswer(shapes.answer)).toBe(true);
    expect(isAgendaLaneProposal(shapes.lane)).toBe(true);
    expect(isAgendaTaskReference(shapes.reference)).toBe(true);
    expect(isAgendaItemOpened(noop)).toBe(true);
  });

  test('a value missing a function, with one that is not a function, or that is not an object, is no provider', () => {
    const { drop: _drop, ...missing } = shapes.answer;
    expect(isAgendaTaskAnswer(missing)).toBe(false);
    expect(isAgendaTaskAnswer({ ...shapes.answer, drop: 'later' })).toBe(false);
    expect(isAgendaLaneProposal({})).toBe(false);
    expect(isAgendaTaskReference({ ...shapes.reference, href: undefined })).toBe(false);
    for (const value of [undefined, null, 'text', 3, true]) {
      expect(isAgendaTaskAnswer(value)).toBe(false);
      expect(isAgendaLaneProposal(value)).toBe(false);
      expect(isAgendaTaskReference(value)).toBe(false);
      expect(isAgendaItemOpened(value)).toBe(false);
    }
    expect(isAgendaItemOpened({})).toBe(false);
  });

  test('the declaration pairs every hook with its own guard', () => {
    const guards = Object.values(AGENDA_APP_HOOKS);
    expect(guards).toHaveLength(4);
    expect(guards.filter(guard => guard(shapes.answer))).toEqual([isAgendaTaskAnswer]);
    expect(guards.filter(guard => guard(shapes.lane))).toEqual([isAgendaLaneProposal]);
    expect(guards.filter(guard => guard(shapes.reference))).toEqual([isAgendaTaskReference]);
    expect(guards.filter(guard => guard(noop))).toEqual([isAgendaItemOpened]);
  });
});

describe('the conversation slot props guard', () => {
  test('wants a ferret and an ask, both words', () => {
    expect(AGENDA_CONVERSATION_SLOT).toBe('agenda.conversation');
    expect(isAgendaConversationSlotProps({ ferret: 'f1', ask: 'A3' })).toBe(true);
    expect(isAgendaConversationSlotProps({ ferret: 'f1', ask: 'A3', onReplied: noop })).toBe(true);
    expect(isAgendaConversationSlotProps({ ferret: 'f1' })).toBe(false);
    expect(isAgendaConversationSlotProps({ ferret: 1, ask: 'A3' })).toBe(false);
    expect(isAgendaConversationSlotProps({ ferret: 'f1', ask: null })).toBe(false);
  });

  test('anything that is not an object has no props', () => {
    for (const value of [undefined, null, 'f1', 3]) expect(isAgendaConversationSlotProps(value)).toBe(false);
  });
});

describe('the fake agenda’s machine agenda', () => {
  test('is an empty, well-formed daemon agenda', async () => {
    const found = await fakeAgenda().daemonAgenda();
    expect(DaemonAgendaSchema.safeParse(found).success).toBe(true);
    expect(found.items).toEqual([]);
    expect(found.resolved).toEqual([]);
    expect(found.count).toBe(0);
    expect(found.parseErrors).toBe(0);
  });
});

describe('the fake agenda’s clear', () => {
  test('counts every open ask and the ferrets that hold one; a dry run changes nothing and a clear empties them', async () => {
    const api = fakeAgenda({ agendaOf: { f1: 2, f2: 0, f3: 3 } });
    expect(await api.clearAgents({ dryRun: true })).toEqual({ cleared: 5, ferrets: 2 });
    expect(await api.clearAgents({ dryRun: true })).toEqual({ cleared: 5, ferrets: 2 });
    expect(await api.clearAgents({ dryRun: false })).toEqual({ cleared: 5, ferrets: 2 });
    expect(await api.clearAgents({ dryRun: false })).toEqual({ cleared: 0, ferrets: 0 });
  });
});

describe('the fake agenda’s roll-up', () => {
  test('is an empty page', async () => {
    expect(await fakeAgenda().open({})).toEqual({ sessions: [] });
  });
});
