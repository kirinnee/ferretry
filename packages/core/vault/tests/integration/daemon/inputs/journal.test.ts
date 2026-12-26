import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { InputRequestFiles, InputSetFiles } from '../../../../contract/index.ts';
import { InputStateJournal } from '../../../../daemon/adapters/inputs/journal.ts';
import {
  type AgendaId,
  INPUT_JOURNAL_EVENT_TYPES,
  type InputEvent,
  type InputRequest,
} from '../../../../daemon/lib/inputs/wire.ts';

const REQUEST = 'a'.repeat(32);
const AT = '2026-11-07T12:00:00.000Z';
const UNTIL = '2026-11-07T12:02:00.000Z';
/** Replays every request, as a restart that is far inside every window would. */
const ALL = () => true;
function fixture() {
  const folder = new MemoryStateFolder();
  const journal = new InputStateJournal(
    folder.port([InputRequestFiles, InputSetFiles]),
    async () => undefined,
    () => new Date(0).toISOString(),
  );
  return { folder, journal };
}
test('replay never reads mutable request records beyond the request files; damaged history fails closed', async () => {
  const { folder, journal } = fixture();
  folder.plant(InputRequestFiles, '{damaged', REQUEST);
  await expect(journal.history(ALL)).rejects.toThrow('input request record cannot be read');
  await expect(journal.promptOf(REQUEST)).rejects.toThrow('input request record cannot be read');
});

describe('the request records', () => {
  const RAISED = '2026-11-07T11:59:00.000Z';
  const request = (over: Partial<InputRequest> = {}): InputRequest =>
    ({
      id: REQUEST,
      sessionId: 'f1',
      agendaItemId: 'A7',
      target: { kind: 'terminal', key: 'dev' },
      prompt: 'Password:',
      sensitivity: 'secret',
      fields: [
        { id: 'user', label: 'User', sensitivity: 'plain', element: { kind: 'selector', selector: '#u' } },
        { id: 'pass', sensitivity: 'secret' },
        { id: 'code', label: 'Code', sensitivity: 'code' },
      ],
      submit: 'offer-owner',
      raisedAt: RAISED,
      expiresAt: UNTIL,
      state: 'pending',
      ...over,
    }) as unknown as InputRequest;
  const published = (state: InputEvent['state'], type: InputEvent['type'], extra: Partial<InputEvent> = {}) =>
    ({
      type,
      requestId: REQUEST,
      agendaItemId: 'A7',
      sessionId: 'f1',
      target: { kind: 'terminal', key: 'dev' },
      sensitivity: 'secret',
      state,
      at: AT,
      ...extra,
    }) as InputEvent;

  function withCards(cards: Record<string, string>) {
    const folder = new MemoryStateFolder();
    const journal = new InputStateJournal(
      folder.port([InputRequestFiles, InputSetFiles]),
      async id => cards[id] as AgendaId | undefined,
      () => new Date(0).toISOString(),
    );
    return { folder, journal };
  }

  test('a request is kept as the ferret raised it, with no value, and read back as its journal events', async () => {
    const { folder, journal } = withCards({ [REQUEST]: 'A7' });
    await journal.publish(
      'f1',
      published('pending', INPUT_JOURNAL_EVENT_TYPES.requested, { expiresAt: UNTIL }),
      request({
        chain: 'A3' as InputRequest['chain'],
        source: { kind: 'sealed', name: 'copy1', from: { kind: 'clipboard' } },
      }),
    );
    const stored = JSON.parse(folder.raw(InputRequestFiles, REQUEST) ?? '{}');
    expect(stored.raise).toEqual({
      target: { kind: 'terminal', key: 'dev' },
      prompt: 'Password:',
      fields: [
        { id: 'user', label: 'User', sensitivity: 'plain', element: { kind: 'selector', selector: '#u' } },
        { id: 'pass', sensitivity: 'secret' },
        { id: 'code', label: 'Code', sensitivity: 'code' },
      ],
      submit: 'offer-owner',
      chain: 'A3',
      source: { kind: 'sealed', name: 'copy1' },
    });
    expect(stored).toMatchObject({ format: 2, id: REQUEST, ferret: 'f1', state: 'pending', raisedAt: RAISED });
    expect(await journal.promptOf(REQUEST)).toBe('Password:');
    expect(await journal.history(ALL)).toEqual([
      {
        type: INPUT_JOURNAL_EVENT_TYPES.requested,
        requestId: REQUEST,
        agendaItemId: 'A7',
        sessionId: 'f1',
        target: { kind: 'terminal', key: 'dev' },
        sensitivity: 'secret',
        submit: 'offer-owner',
        sealed: 'copy1',
        state: 'pending',
        expiresAt: UNTIL,
        at: RAISED,
      },
    ]);
  });

  test('a request of many secrets is kept in its own folder with what each row came to, and a later event keeps those words', async () => {
    const { folder, journal } = withCards({ [REQUEST]: 'A7' });
    const rows = [
      { id: 'a', kind: 'secret', name: 'DEMO_ALPHA', why: 'the demo alpha service' },
      { id: 'note', kind: 'text', label: 'Anything else?' },
    ];
    const target = { kind: 'secrets', key: 'set', rows };
    await journal.publish(
      'f1',
      published('pending', INPUT_JOURNAL_EVENT_TYPES.requested, { expiresAt: UNTIL, target } as Partial<InputEvent>),
      request({
        target,
        fields: [
          { id: 'a', sensitivity: 'secret' },
          { id: 'note', label: 'Anything else?', sensitivity: 'plain' },
        ],
        results: [{ id: 'a', status: 'saved' }],
      } as unknown as Partial<InputRequest>),
    );
    expect(folder.raw(InputRequestFiles, REQUEST)).toBeUndefined();
    const stored = JSON.parse(folder.raw(InputSetFiles, REQUEST) ?? '{}');
    expect(stored.raise).toEqual({ target, prompt: 'Password:', submit: 'offer-owner' });
    expect(stored.results).toEqual([{ id: 'a', status: 'saved' }]);
    expect(await journal.promptOf(REQUEST)).toBe('Password:');

    await journal.publish(
      'f1',
      published('expired', INPUT_JOURNAL_EVENT_TYPES.expired, {
        reason: 'expired' as InputEvent['reason'],
        target,
      } as Partial<InputEvent>),
    );
    expect(JSON.parse(folder.raw(InputSetFiles, REQUEST) ?? '{}').results).toEqual([{ id: 'a', status: 'saved' }]);
    expect(folder.raw(InputRequestFiles, REQUEST)).toBeUndefined();
  });

  test('a later event moves the state and keeps what the first one raised, its instants and its reason', async () => {
    const { journal } = withCards({ [REQUEST]: 'A7' });
    await journal.publish(
      'f1',
      published('pending', INPUT_JOURNAL_EVENT_TYPES.requested, { expiresAt: UNTIL }),
      request(),
    );
    await journal.publish(
      'f1',
      published('expired', INPUT_JOURNAL_EVENT_TYPES.expired, { reason: 'expired' as InputEvent['reason'] }),
    );
    const [event] = await journal.history(ALL);
    expect(event).toMatchObject({
      type: INPUT_JOURNAL_EVENT_TYPES.expired,
      state: 'expired',
      reason: 'expired',
      expiresAt: UNTIL,
      at: RAISED,
    });
    expect(event?.sealed).toBeUndefined();
  });

  test('an event for a request nothing was raised for keeps nothing', async () => {
    const { folder, journal } = withCards({});
    await journal.publish('f1', published('cancelled', INPUT_JOURNAL_EVENT_TYPES.cancelled));
    expect(folder.raw(InputRequestFiles, REQUEST)).toBeUndefined();
    expect(await journal.history(ALL)).toEqual([]);
    expect(await journal.promptOf(REQUEST)).toBeUndefined();
  });

  test('a record that named one sensitivity instead of fields is as careful as that one', async () => {
    const { folder, journal } = withCards({ [REQUEST]: 'A7' });
    folder.plant(
      InputRequestFiles,
      JSON.stringify({
        format: 2,
        id: REQUEST,
        ferret: 'f1',
        raise: { target: { kind: 'page', key: 'login' }, prompt: 'Sign in', sensitivity: 'private', submit: 'agent' },
        state: 'delivered',
        raisedAt: RAISED,
        expiresAt: UNTIL,
      }),
      REQUEST,
    );
    const [event] = await journal.history(ALL);
    // A record that never named fields is as careful as the one sensitivity it did name.
    expect(event).toMatchObject({ sensitivity: 'private', submit: 'agent', type: INPUT_JOURNAL_EVENT_TYPES.delivered });
  });

  test('history spans every ferret, and a request the replay refuses is not looked up', async () => {
    const other = 'b'.repeat(32);
    const { journal } = withCards({ [REQUEST]: 'A7', [other]: 'A8' });
    await journal.publish('f1', published('pending', INPUT_JOURNAL_EVENT_TYPES.requested), request());
    await journal.publish(
      'f2',
      published('pending', INPUT_JOURNAL_EVENT_TYPES.requested, { requestId: other, sessionId: 'f2' }),
      request({ id: other, sessionId: 'f2' } as Partial<InputRequest>),
    );
    expect((await journal.history(ALL)).map(event => [event.sessionId, event.requestId])).toEqual([
      ['f1', REQUEST],
      ['f2', other],
    ]);
    // A request the replay refuses is not replayed, and its card is not even looked up.
    expect(await journal.history(() => false)).toEqual([]);
  });
});
