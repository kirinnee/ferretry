import { expect, test } from 'bun:test';
import {
  AgendaActionSchema,
  AgendaBodySchema,
  AgendaCreateSchema,
  AgendaReplyInputSchema,
  RaiseInputSchema,
  TopicBodySchema,
  topicAutonomy,
  autonomyAnswered,
  requireTopicPreferences,
  TopicCreateSchema,
  answerOfReply,
  currentAction,
  nextThread,
  replyProblem,
  threadProblem,
  type AgendaAction,
  type AgendaRound,
} from '../../contract/v2/index.ts';

const ETAG = 'A1.v1';
const choice: AgendaAction = {
  type: 'choice',
  options: [
    { id: 'now', label: 'Ship now' },
    { id: 'later', label: 'Ship Monday', detail: 'after the freeze' },
  ],
  recommended: 'later',
  why: 'Friday deploys are risky.',
};
const form: AgendaAction = {
  type: 'form',
  fields: [
    { id: 'region', type: 'one', label: 'Region', options: [{ label: 'eu' }, { label: 'us' }] },
    { id: 'note', type: 'text', label: 'Note', required: false },
    { id: 'ok', type: 'yesno', label: 'Sure?' },
  ] as never,
};

test('a topic holds a premise, a context and free-form tabs, and no type or action', () => {
  const topic = TopicBodySchema.parse({
    title: 'Release 5',
    premise: 'We ship 5.0.',
    tabs: [{ id: 'status', title: 'Status', type: 'status', body: '**On track**' }],
  });
  expect(topic.context).toBe('');
  expect(TopicBodySchema.safeParse({ ...topic, type: 'x' }).success).toBe(false);
  expect(TopicBodySchema.safeParse({ ...topic, action: { type: 'got-it' } }).success).toBe(false);
});

test('tab ids are unique, slug-shaped and bounded together', () => {
  const tab = { id: 'a', title: 'A', type: 'free text', body: 'x' };
  expect(TopicBodySchema.safeParse({ title: 't', premise: 'p', tabs: [tab, tab] }).success).toBe(false);
  expect(TopicBodySchema.safeParse({ title: 't', premise: 'p', tabs: [{ ...tab, id: 'Bad Id' }] }).success).toBe(false);
  const big = (id: string) => ({ ...tab, id, body: 'x'.repeat(200_000) });
  expect(TopicBodySchema.safeParse({ title: 't', premise: 'p', tabs: [big('a'), big('b'), big('c')] }).success).toBe(
    false,
  );
});

test('a topic is created with no etag; standing is gone (every one-off request gets its own topic)', () => {
  const made = TopicCreateSchema.parse({ topic: { title: 't', premise: 'p', tabs: [] } });
  expect(made.urgency).toBe(1);
  expect(TopicCreateSchema.safeParse({ topic: { title: 't', premise: 'p', tabs: [] }, standing: true }).success).toBe(
    false,
  );
});

test('an action is always one of got-it, later, choice or form', () => {
  expect(AgendaActionSchema.safeParse({ type: 'got-it' }).success).toBe(true);
  expect(AgendaActionSchema.safeParse({ type: 'later' }).success).toBe(true);
  expect(AgendaActionSchema.safeParse(choice).success).toBe(true);
  expect(AgendaActionSchema.safeParse(form).success).toBe(true);
  expect(AgendaActionSchema.safeParse({ type: 'reply' }).success).toBe(false);
});

test('a choice names its options, two at least and all different; the pick may be left out, and is one of them', () => {
  const { recommended: _drop, ...noAdvice } = choice as Extract<AgendaAction, { type: 'choice' }>;
  expect(AgendaActionSchema.safeParse(noAdvice).success).toBe(true);
  expect(AgendaActionSchema.safeParse({ type: 'choice', recommended: 'now', why: 'x' }).success).toBe(false);
  expect(AgendaActionSchema.safeParse({ ...choice, why: '' }).success).toBe(false);
  expect(AgendaActionSchema.safeParse({ ...choice, recommended: 'nope' }).success).toBe(false);
  expect(
    AgendaActionSchema.safeParse({ ...choice, options: [(choice as { options: unknown[] }).options[0]] }).success,
  ).toBe(false);
  const dup = [
    { id: 'a', label: 'A' },
    { id: 'a', label: 'B' },
  ];
  expect(AgendaActionSchema.safeParse({ ...choice, options: dup, recommended: 'a' }).success).toBe(false);
  const sameLabel = [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'A' },
  ];
  expect(AgendaActionSchema.safeParse({ ...choice, options: sameLabel, recommended: 'a' }).success).toBe(false);
});

test('a form has unique fields whose ids are the answer keys', () => {
  expect(AgendaActionSchema.safeParse({ type: 'form', fields: [] }).success).toBe(false);
  const field = { id: 'a', type: 'text', label: 'A' };
  expect(AgendaActionSchema.safeParse({ type: 'form', fields: [field, field] }).success).toBe(false);
  expect(AgendaActionSchema.safeParse({ type: 'form', fields: [{ ...field, id: '1' }] }).success).toBe(false);
});

const body = (rounds: unknown[] = [{ action: { type: 'got-it' }, after: 'Nothing; it is closed.' }]) => ({
  title: 'Spec ready',
  topic: 'A1',
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds,
});

test('an agenda names its topic, has at least one round and defaults its links', () => {
  const agenda = AgendaBodySchema.parse(body());
  expect(agenda.links).toEqual({ tasks: [], artifacts: [] });
  expect(AgendaBodySchema.safeParse({ ...body(), topic: undefined }).success).toBe(false);
  expect(AgendaBodySchema.safeParse(body([])).success).toBe(false);
  expect(
    AgendaBodySchema.safeParse({
      ...body(),
      links: { tasks: ['F12'], artifacts: [{ kind: 'spec', title: 'Spec', ref: 'docs/spec.md' }] },
    }).success,
  ).toBe(true);
  expect(AgendaBodySchema.safeParse({ ...body(), links: { tasks: ['x'], artifacts: [] } }).success).toBe(false);
  expect(
    AgendaBodySchema.safeParse({ ...body(), links: { tasks: [], artifacts: [{ kind: 'note', title: 't', ref: 'r' }] } })
      .success,
  ).toBe(false);
});

test('a new agenda has one round', () => {
  const two = [
    { action: { type: 'got-it' }, after: 'a' },
    { action: { type: 'got-it' }, after: 'b' },
  ];
  expect(AgendaCreateSchema.safeParse({ agenda: body() }).success).toBe(true);
  expect(AgendaCreateSchema.safeParse({ agenda: body(two) }).success).toBe(false);
});

test('a raise can never make a topic or an agenda', () => {
  const raise = { kind: 'topic', title: 't', why: 'w', raisedBy: 'daemon' };
  expect(RaiseInputSchema.safeParse(raise).success).toBe(false);
  expect(RaiseInputSchema.safeParse({ ...raise, kind: 'agenda' }).success).toBe(false);
  expect(RaiseInputSchema.safeParse({ ...raise, kind: 'notice' }).success).toBe(true);
});

test('a reply must fit the action of the round it answers', () => {
  expect(replyProblem({ type: 'got-it' }, { type: 'got-it' })).toBeUndefined();
  expect(replyProblem({ type: 'got-it' }, { type: 'choice', choice: 'now' })).toContain('asks for got-it');
  expect(replyProblem(choice, { type: 'choice', choice: 'now' })).toBeUndefined();
  expect(replyProblem(choice, { type: 'choice', choice: 'zzz' })).toContain('not one of the options');
  expect(
    replyProblem({ type: 'later' }, { type: 'later', until: '2026-12-20T00:00:00.000Z' as never }),
  ).toBeUndefined();
});

test('a form reply names known fields, may leave any field empty and keeps one-of values to their options', () => {
  const reply = (values: Record<string, string>) => replyProblem(form, { type: 'form', values });
  expect(reply({ region: 'eu', ok: 'Yes' })).toBeUndefined();
  expect(reply({ region: 'eu', ok: 'Yes', note: 'hi' })).toBeUndefined();
  expect(reply({ region: 'eu', ok: 'Yes', zzz: 'x' })).toContain('no field zzz');
  expect(reply({ region: 'eu' })).toBeUndefined();
  expect(reply({ region: 'eu', ok: '  ' })).toBeUndefined();
  expect(reply({})).toBeUndefined();
  expect(reply({ region: 'asia', ok: 'Yes' })).toContain('field region is one of: eu, us');
  expect(reply({ region: 'eu', ok: 'Maybe' })).toContain('field ok is one of: Yes, No');
});

test('a pick-many reply lists the options it picked, each one an option the field offered', () => {
  const many: AgendaAction = {
    type: 'form',
    fields: [{ id: 'regions', type: 'many', label: 'Regions', options: [{ label: 'eu' }, { label: 'us' }] }] as never,
  };
  const reply = (values: Record<string, string | string[]>) => replyProblem(many, { type: 'form', values });
  expect(reply({ regions: ['eu', 'us'] })).toBeUndefined();
  expect(reply({ regions: ['eu'] })).toBeUndefined();
  expect(reply({ regions: ['mars'] })).toContain('mars is not an option of field regions (eu, us)');
  expect(reply({ regions: ['eu', 'mars'] })).toContain('mars is not an option');
  expect(reply({ regions: 'eu' })).toContain('takes a list');
  expect(reply({ regions: ['eu', ' eu '] })).toContain('lists an option twice');
  expect(reply({ regions: [] })).toBeUndefined();
  expect(reply({ regions: [' '] })).toContain('is not an option of field regions');
  // a field that takes one answer takes a string, not a list
  expect(replyProblem(form, { type: 'form', values: { region: ['eu'], ok: 'Yes' } })).toContain('takes one answer');
  expect(
    AgendaReplyInputSchema.safeParse({ etag: ETAG, reply: { type: 'form', values: { regions: [1] } } }).success,
  ).toBe(false);
});

test('a reply becomes the store’s answer, carrying the version it was read at', () => {
  expect(answerOfReply({ type: 'got-it' }, 3)).toEqual({ effect: 'done', version: 3 });
  expect(answerOfReply({ type: 'choice', choice: 'now' }, 3)).toEqual({ effect: 'choose', choice: 'now', version: 3 });
  expect(answerOfReply({ type: 'choice', choice: 'now', text: 'because' }, 3)).toEqual({
    effect: 'choose',
    choice: 'now',
    text: 'because',
    version: 3,
  });
  expect(answerOfReply({ type: 'form', values: { a: ['x', 'y'], b: 'c' } }, 3)).toEqual({
    effect: 'done',
    values: { a: ['x', 'y'], b: 'c' },
    version: 3,
  });
  expect(answerOfReply({ type: 'form', values: { a: 'b' } }, 3)).toEqual({
    effect: 'done',
    values: { a: 'b' },
    version: 3,
  });
  // one send takes everything: the words in the message box go beside a form and a Got it, as they always could beside a choice
  const beside = { type: 'form', values: { note: 'x' }, text: 'and this', fromBefore: ['note'] } as const;
  expect(AgendaReplyInputSchema.parse({ etag: ETAG, reply: beside }).reply as never).toEqual(beside as never);
  expect(answerOfReply(beside as never, 3)).toEqual({
    effect: 'done',
    values: { note: 'x' },
    text: 'and this',
    fromBefore: ['note'],
    version: 3,
  });
  expect(answerOfReply({ type: 'got-it', text: 'thanks' }, 3)).toEqual({ effect: 'done', text: 'thanks', version: 3 });
  expect(AgendaReplyInputSchema.safeParse({ etag: ETAG, reply: { ...beside, text: ' ' } }).success).toBe(false);
  // a field called "from before" holds something: one left empty was not taken from anywhere
  expect(replyProblem(form, { type: 'form', values: { note: 'x' }, fromBefore: ['note'] })).toBeUndefined();
  expect(replyProblem(form, { type: 'form', values: { note: ' ' }, fromBefore: ['note'] })).toContain('holds nothing');
  expect(replyProblem(form, { type: 'form', values: {}, fromBefore: ['toString'] })).toContain('holds nothing');
  expect(AgendaReplyInputSchema.safeParse({ etag: ETAG, reply: { type: 'later', until: 'soon' } }).success).toBe(false);
  // a later may leave its time out (it then returns after LATER_DEFAULT_DAYS), or give one
  expect(AgendaReplyInputSchema.safeParse({ etag: ETAG, reply: { type: 'later' } }).success).toBe(true);
  expect(
    AgendaReplyInputSchema.safeParse({ etag: ETAG, reply: { type: 'later', until: '2026-12-20T00:00:00.000Z' } })
      .success,
  ).toBe(true);
});

const round = (type: 'got-it' | 'later', after = 'a'): AgendaRound => ({ action: { type }, after });
const answered = (r: AgendaRound): AgendaRound => ({
  ...r,
  reply: { at: '2026-12-17T00:00:00.000Z' as never, by: 'host', answer: { effect: 'done' } },
});

test('the thread: history is frozen, the waiting round is rewritten in place, an answered one is followed by exactly one', () => {
  const one = [round('got-it')];
  expect(threadProblem(one, false, [round('later', 'new words')])).toBeUndefined();
  expect(threadProblem(one, false, [round('got-it'), round('got-it')])).toContain('still waiting');
  expect(threadProblem([round('got-it'), round('got-it')], false, [round('got-it')])).toContain('still waiting');
  expect(threadProblem(one, true, [round('got-it'), round('later')])).toBeUndefined();
  expect(threadProblem(one, true, [round('got-it')])).toBeUndefined();
  expect(threadProblem(one, true, [round('later'), round('got-it')])).toContain('round 1');
  expect(threadProblem(one, true, [])).toContain('round 1');
  expect(threadProblem(one, true, [round('got-it'), round('got-it'), round('got-it')])).toContain('exactly one round');
  const history = [answered(round('got-it')), round('got-it')];
  expect(threadProblem(history, false, [round('got-it'), round('later')])).toBeUndefined();
  expect(threadProblem(history, false, [round('later'), round('later')])).toContain('round 1');
});

test('the stored thread keeps replies, freezes the owner’s reply and takes the writer’s new round', () => {
  const reply = answered(round('got-it')).reply;
  const stored = [answered(round('got-it')), round('got-it', 'second')];
  expect(nextThread(stored, undefined, [round('got-it'), round('later', 'rewritten')])).toEqual([
    stored[0] as AgendaRound,
    { action: { type: 'later' }, after: 'rewritten' },
  ]);
  expect(nextThread(stored, reply, [round('got-it'), round('got-it', 'second'), round('later', 'third')])).toEqual([
    stored[0] as AgendaRound,
    { ...(stored[1] as AgendaRound), reply },
    { action: { type: 'later' }, after: 'third' },
  ]);
  expect(currentAction(stored)).toEqual({ type: 'got-it' });
});

test('an optional field is checked for its shape and every member first: only an omitted field or an empty list is no selection', () => {
  const optional: AgendaAction = {
    type: 'form',
    fields: [
      { id: 'region', type: 'many', label: 'Region', required: false, options: [{ label: 'EU' }, { label: 'US' }] },
      { id: 'size', type: 'one', label: 'Size', required: false, options: [{ label: 'S' }, { label: 'L' }] },
    ] as never,
  };
  const reply = (values: Record<string, string | string[]>) => replyProblem(optional, { type: 'form', values });
  expect(reply({})).toBeUndefined();
  expect(reply({ region: [] })).toBeUndefined();
  expect(reply({ size: '' })).toBeUndefined();
  expect(reply({ region: ['EU'], size: 'L' })).toBeUndefined();
  expect(reply({ region: [' '] })).toContain('is not an option of field region');
  expect(reply({ region: [''] })).toContain('is not an option of field region');
  expect(reply({ region: ['EU', ' '] })).toContain('is not an option of field region');
  expect(reply({ region: '' })).toContain('takes a list');
  expect(reply({ size: [] })).toContain('takes one answer');
  expect(reply({ size: ['S'] })).toContain('takes one answer');
});

test('topic autonomy distinguishes unanswered from ask, while pins default and remain bounded', () => {
  const old = { title: 'T', premise: 'P', tabs: [] };
  const body = TopicBodySchema.parse(old);
  expect(body.pinned).toEqual([]);
  expect(body).not.toHaveProperty('autonomy');
  expect(topicAutonomy(body)).toBe('ask');
  expect(autonomyAnswered(body)).toBe(false);
  for (const autonomy of ['own', 'ask'] as const) {
    const answered = TopicBodySchema.parse({ ...old, autonomy });
    expect(topicAutonomy(answered)).toBe(autonomy);
    expect(autonomyAnswered(answered)).toBe(true);
  }
  expect(TopicBodySchema.safeParse({ ...old, autonomy: 'yes' }).success).toBe(false);
  const pin = { id: 'idea', text: 'Keep this suggestion' };
  expect(TopicBodySchema.parse({ ...old, pinned: [pin] }).pinned).toEqual([pin]);
  for (const pinned of [
    [pin, pin],
    Array.from({ length: 13 }, (_, i) => ({ ...pin, id: `p-${i}` })),
    [{ ...pin, id: 'Bad' }],
    [{ ...pin, text: 'a\nb' }],
    [{ ...pin, text: '' }],
    [{ ...pin, text: 'x'.repeat(201) }],
    [{ ...pin, text: 'a\u0000b' }],
  ])
    expect(TopicBodySchema.safeParse({ ...old, pinned }).success).toBe(false);
  expect(() => requireTopicPreferences('f1', { pinned: [] })).not.toThrow();
  expect(() => requireTopicPreferences('host', { autonomy: 'own', pinned: [pin] })).not.toThrow();
  expect(() => requireTopicPreferences('f1', { autonomy: 'ask' })).toThrow('owner');
  expect(() => requireTopicPreferences('f1', { pinned: [pin] })).toThrow('owner');
  expect(() => requireTopicPreferences('f1', {}, { autonomy: 'own' })).toThrow('owner');
});
