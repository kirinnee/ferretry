import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { OwnerAnswers } from '../../../daemon/adapters/owner-answers.ts';
import { ConversationLedger } from '../../../daemon/adapters/owner-said.ts';
import { workTask } from '../../support/work.ts';

const MADE = '2026-12-24T11:00:00.000Z';
const LATER = '2026-12-24T12:00:00.000Z';
const BEFORE = '2026-12-24T10:00:00.000Z';
const TOPIC = { ferret: 'f1', id: 'A7' };
const task = { ...workTask({ stage: 'triage', topic: TOPIC }), createdAt: MADE } as unknown as Task;

interface Given {
  readonly choice?: string;
  readonly text?: string;
  readonly values?: Record<string, string | string[]>;
  readonly by?: string;
  readonly at?: string;
  readonly tasks?: readonly string[];
  readonly topic?: string;
  readonly talk?: readonly { who: string; text: string; at: string }[];
}
const OPTIONS = [
  { id: 'just-do-it-no-plan', label: 'Yes' },
  { id: 'b', label: 'Build it without a plan' },
  { id: 'c', label: 'Write a plan' },
];
/** Asks with one answered agenda, as `TopicsService` reads it: an option id in the answer and in the talk, the labels in the round. */
const asks = (given: Given) => {
  const by = given.by ?? 'device:phone';
  const at = given.at ?? LATER;
  const said = given.text ?? given.choice;
  const answer = { effect: 'choose', choice: given.choice, text: given.text, values: given.values };
  const action = given.values === undefined ? { type: 'choice', options: OPTIONS } : { type: 'form', fields: [] };
  return {
    find: async (query: { in: string }) => ({ rows: query.in === 'ferret:f1' ? [{ id: 'A9' }] : [], next: null }),
    show: async () => ({ id: 'A9', about: { kind: 'ferret', ref: 'f1' }, title: 'Just do it, no plan?' }),
    child: async () => ({
      rows: [...(said === undefined ? [] : [{ who: by, text: said, at }]), ...(given.talk ?? [])],
    }),
    readAgenda: async () => ({
      id: 'A9',
      topic: given.topic ?? 'A7',
      agenda: { rounds: [{ action, reply: { at, by, answer } }], links: { tasks: given.tasks ?? [] } },
    }),
  };
};
const words = async (given: Given) => await new OwnerAnswers(asks(given) as never).to('f1', task);

describe('what the owner wrote on his agenda', () => {
  test('the label he pressed and the text he typed, each once a message of his', async () => {
    expect(await words({ choice: 'b' })).toEqual(['Build it without a plan']);
    expect(await words({ choice: 'c', text: 'but short' })).toEqual(['Write a plan', 'but short']);
  });

  test('never the id of an option: he saw its label, and that says only Yes', async () => {
    expect(await words({ choice: 'just-do-it-no-plan' })).toEqual(['Yes']);
  });

  test('the fields of a form, a list of picks too', async () => {
    expect(await words({ values: { a: 'no plan, please', b: ['Small', 'Today'] } })).toEqual([
      'no plan, please',
      'Small',
      'Today',
    ]);
  });

  test('a text on an item that is still open, and none a ferret or the program wrote there', async () => {
    const talk = [
      { who: 'host', text: 'just do it, no plan', at: LATER },
      { who: 'f1', text: 'no plan then?', at: LATER },
      { who: 'daemon', text: 'no plan', at: LATER },
      { who: 'host', text: 'skip the plan', at: BEFORE },
    ];
    expect(await words({ by: 'f1', talk })).toEqual(['just do it, no plan']);
  });

  test('a lead that answers for its helper is not the owner, and an answer from before the task is about something else', async () => {
    expect(await words({ choice: 'b', by: 'my-lead' })).toEqual([]);
    expect(await words({ choice: 'b', at: BEFORE })).toEqual([]);
  });

  test('an item that names another task or lies on another topic never opens this one', async () => {
    expect(await words({ choice: 'b', tasks: ['F99'] })).toEqual([]);
    expect(await words({ choice: 'b', topic: 'A8' })).toEqual([]);
    expect(await words({ choice: 'b', topic: 'A8', tasks: [task.id] })).toEqual(['Build it without a plan']);
  });

  test('an older item with no rounds: its form, and what stands in its talk', async () => {
    const old = {
      find: async () => ({ rows: [{ id: 'A3' }], next: null }),
      show: async () => ({
        id: 'A3',
        about: { kind: 'task', ref: task.id },
        answeredBy: 'host',
        closedAt: LATER,
        answer: { effect: 'done', values: { a: 'no plan' } },
      }),
      child: async () => ({ rows: [{ who: 'host', text: 'Build it', at: LATER }], next: null }),
    };
    expect(await new OwnerAnswers(old as never).to('f1', task)).toEqual(['no plan', 'Build it']);
  });

  test('ownerOn gives them after the chat; Asks that cannot be read is no "he said nothing"', async () => {
    const chat = () =>
      ({
        sends: async () => ({ sends: [{ sendId: 's1', acceptedAt: LATER, senderKind: 'human', message: 'go on' }] }),
        ownerWords: async () => ({ ok: true, value: { words: ['go on'] } }),
      }) as never;
    const both = new ConversationLedger(chat, new OwnerAnswers(asks({ choice: 'b' }) as never));
    expect(await both.ownerOn('f1', task)).toEqual(['go on', 'Build it without a plan']);
    const down = { to: async () => await Promise.reject(new Error('the store is busy')) };
    await expect(new ConversationLedger(chat, down).ownerOn('f1', task)).rejects.toThrow('the store is busy');
  });
});
