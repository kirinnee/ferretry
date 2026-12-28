import { describe, expect, test } from 'bun:test';
import should from 'should';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { z } from 'zod';
import { InputRequestFiles, InputSetFiles, InputSignInFiles } from '../../../../contract/index.ts';
import { InputStateJournal } from '../../../../daemon/adapters/inputs/journal.ts';
import {
  build as signInWorld,
  FERRET,
  flush,
  HOST,
  NAME,
  ONE_TIME,
  open,
  pageFacts,
  press,
  SECRET,
  step,
} from '../../../unit/daemon/sign-in-run/world.ts';
import {
  type AgendaId,
  INPUT_JOURNAL_EVENT_TYPES,
  type InputEvent,
  type InputRequest,
} from '../../../../daemon/lib/inputs/wire.ts';

/**
 * THE ORDINARY RECORD AS THE RELEASE BEFORE MANY SECRETS (base 3006350e29) READ IT: FROZEN HERE, never imported, so a change to
 * the live schema can not move it. Strict, format 1, no `results`, no target kind `secrets`. `config/store-schemas.tsv` holds
 * the exact hash of the live schema (the old line, unchanged); this is the row that shows the old reader accepting the new
 * build's file, which is what a step back to that release does.
 */
const FrozenBefore = z.strictObject({
  format: z.literal(1),
  id: z.string(),
  ferret: z.string(),
  raise: z.strictObject({
    target: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('terminal'), key: z.string() }),
      z.strictObject({ kind: z.literal('page'), key: z.string() }),
      z.strictObject({ kind: z.literal('secret'), key: z.string(), scope: z.string().optional() }),
    ]),
    prompt: z.string(),
    sensitivity: z.string().optional(),
    fields: z.array(z.looseObject({ id: z.string() })).optional(),
    submit: z.string(),
    expiresInSeconds: z.number().optional(),
    blocking: z.boolean().optional(),
    chain: z.string().optional(),
    secretHint: z.string().optional(),
    factor: z.string().optional(),
    source: z.looseObject({ kind: z.string() }).optional(),
  }),
  state: z.string(),
  reason: z.string().optional(),
  raisedAt: z.string(),
  expiresAt: z.string(),
  card: z.looseObject({ id: z.string() }).optional(),
});

const REQUEST = 'a'.repeat(32);
const AT = '2026-11-07T12:00:00.000Z';
const UNTIL = '2026-11-07T12:02:00.000Z';
/** Replays every request, as a restart that is far inside every window would. */
const ALL = () => true;
function fixture() {
  const folder = new MemoryStateFolder();
  const journal = new InputStateJournal(
    folder.port([InputRequestFiles, InputSetFiles, InputSignInFiles]),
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
      folder.port([InputRequestFiles, InputSetFiles, InputSignInFiles]),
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
    expect(stored).toMatchObject({ format: 1, id: REQUEST, ferret: 'f1', state: 'pending', raisedAt: RAISED });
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

  test('the way back: the build before reads the ordinary record the new build wrote, and never lists the folder of rows', async () => {
    const SET = 'b'.repeat(32);
    const { folder, journal } = withCards({ [REQUEST]: 'A7', [SET]: 'A8' });
    await journal.publish(
      'f1',
      published('pending', INPUT_JOURNAL_EVENT_TYPES.requested, { expiresAt: UNTIL }),
      request(),
    );
    const target = {
      kind: 'secrets',
      key: 'set',
      rows: [{ id: 'a', kind: 'secret', name: 'DEMO_ALPHA', why: 'the demo' }],
    };
    await journal.publish(
      'f1',
      published('pending', INPUT_JOURNAL_EVENT_TYPES.requested, {
        requestId: SET,
        expiresAt: UNTIL,
        target,
      } as Partial<InputEvent>),
      request({ id: SET, target, fields: [{ id: 'a', sensitivity: 'secret' }] } as unknown as Partial<InputRequest>),
    );
    // A sign-in beside them, as a home that holds both new places.
    const SIGN_IN = 'c'.repeat(32);
    const signIn = { kind: 'sign-in', key: 'run' };
    const signInFields = [{ id: 'password', sensitivity: 'secret' }];
    await journal.publish(
      'f1',
      published('pending', INPUT_JOURNAL_EVENT_TYPES.requested, {
        requestId: SIGN_IN,
        expiresAt: UNTIL,
        target: signIn,
      } as Partial<InputEvent>),
      request({ id: SIGN_IN, target: signIn, fields: signInFields } as unknown as Partial<InputRequest>),
    );
    // The ordinary file is one the frozen old reader accepts, key for key.
    expect(FrozenBefore.safeParse(JSON.parse(folder.raw(InputRequestFiles, REQUEST) ?? '{}')).success).toBe(true);
    // The old build lists only input-requests/: the request of rows and the sign-in are not in it, so it never meets a record it
    // cannot read (and the folder of rows is as the old build knew it: the sign-in is not there either).
    expect(await folder.port([InputRequestFiles]).list(InputRequestFiles)).toEqual([REQUEST]);
    expect(await folder.port([InputSetFiles]).list(InputSetFiles)).toEqual([SET]);
    expect(folder.raw(InputRequestFiles, SET)).toBeUndefined();
    expect(folder.raw(InputSetFiles, SIGN_IN)).toBeUndefined();
    expect(JSON.parse(folder.raw(InputSetFiles, SET) ?? '{}').format).toBe(1);
    expect(JSON.parse(folder.raw(InputSignInFiles, SIGN_IN) ?? '{}').format).toBe(1);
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
        format: 1,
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

describe('one sign-in as one request: what was typed is found nowhere it must not be', () => {
  test("I111 should find the password and the code in no journal file, event, audit record, error, message, card or the ferret's view, and the username only on the owner's own card", async () => {
    const folder = new MemoryStateFolder();
    const journal = new InputStateJournal(
      folder.port([InputRequestFiles, InputSetFiles, InputSignInFiles]),
      async () => undefined,
      () => new Date(0).toISOString(),
    );
    const w = signInWorld({ journal });
    const run = await open(w);
    const seen: string[] = [];
    const cards: string[] = [];
    const watch = async (): Promise<void> => {
      const [request] = await w.service.list(HOST, FERRET);
      if (request !== undefined) {
        cards.push(JSON.stringify(request));
        seen.push(JSON.stringify(await w.service.agentView(FERRET, request.agendaItemId, 0)));
      }
    };
    const errors: string[] = [];
    const fails = async (act: () => Promise<unknown>): Promise<void> => {
      try {
        await act();
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    };

    const login = run.step(step('login'));
    await flush();
    await watch();
    // A press on a card that was redrawn since, and one that names the wrong boxes: each an error that must name no value.
    const [asked] = await w.service.list(HOST, FERRET);
    await fails(async () =>
      w.service.deliver(
        FERRET,
        asked?.id as string,
        { deliveryId: 'dstale0001' as never, observedDigest: 'f'.repeat(64), fields: [], submit: true },
        HOST,
      ),
    );
    await press(w, FERRET, run, { username: NAME, password: SECRET });
    await login;
    await watch();
    w.world.facts = pageFacts(['code']);
    const code = run.step(step('code'));
    await flush();
    await press(w, FERRET, run, { code: ONE_TIME });
    await code;
    await watch();
    await run.yours('The page needs a press.');
    await watch();
    await run.end('worked');
    await watch();
    const [offer] = await w.service.list(HOST, FERRET);
    await w.service.saveSignIn(FERRET, offer?.id as string, { choice: 'save' }, HOST);
    await fails(async () => w.service.saveSignIn(FERRET, offer?.id as string, { choice: 'save' }, HOST));
    await watch();

    const disk = [...folder.files.values()].join('\n');
    const everywhere = JSON.stringify({ events: w.events, audits: w.audits, tells: w.tells, errors, seen, disk });
    should(disk.length).be.above(0);
    for (const value of [SECRET, ONE_TIME]) {
      should(everywhere.includes(value)).equal(false);
      should(cards.join('\n').includes(value)).equal(false);
    }
    // The username is plain: only the owner's own card says it (the Save question), and no journal file, event, audit
    // record, error, message or the ferret's view does.
    should(everywhere.includes(NAME)).equal(false);
    should(cards.join('\n').includes(NAME)).equal(true);
    should(errors.length).be.aboveOrEqual(2);
  });
});

describe('a sign-in is kept in a folder of its own', () => {
  test('I112 should write a sign-in only into its own folder, and leave both older folders and every other file without the kind', async () => {
    const folder = new MemoryStateFolder();
    const make = () =>
      new InputStateJournal(
        folder.port([InputRequestFiles, InputSetFiles, InputSignInFiles]),
        async () => 'A1' as never,
        () => new Date(0).toISOString(),
      );
    const w = signInWorld({ journal: make() });
    const run = await open(w);
    const login = run.step(step('login'));
    await flush();
    await press(w, FERRET, run, { username: NAME, password: SECRET });
    await login;
    await run.end('worked');
    const [offer] = await w.service.list(HOST, FERRET);
    await w.service.saveSignIn(FERRET, offer?.id as string, { choice: 'save' }, HOST);

    const paths = [...folder.files.keys()];
    const holding = paths.filter(path => (folder.files.get(path) ?? '').includes('sign-in'));
    // The two older folders are read by a release that does not know the kind, and a file it cannot read there fails the Vault
    // closed: nothing of a sign-in may be in either, nor in any other stored file.
    should(holding.length).be.above(0);
    should(holding.every(path => path.startsWith('input-sign-in-requests/'))).equal(true);
    should(paths.some(path => path.startsWith('input-requests/') || path.startsWith('input-set-requests/'))).equal(
      false,
    );

    // A restart reads it back from its own folder.
    const [record] = await make().history(ALL);
    should(record?.target.kind).equal('sign-in');
  });
});

describe('a sign-in record that cannot be read is left behind', () => {
  const torn = 'd'.repeat(32);
  const GOOD = 'e'.repeat(32);

  test('I113 should open the Vault, read every other request and say one line with the name when a sign-in file is torn', async () => {
    const folder = new MemoryStateFolder();
    const lines: string[] = [];
    const journal = new InputStateJournal(
      folder.port([InputRequestFiles, InputSetFiles, InputSignInFiles]),
      async () => 'A7' as never,
      () => new Date(0).toISOString(),
      undefined,
      undefined,
      line => void lines.push(line),
    );
    await journal.publish(
      'f1',
      {
        type: INPUT_JOURNAL_EVENT_TYPES.requested,
        requestId: GOOD,
        agendaItemId: 'A7',
        sessionId: 'f1',
        target: { kind: 'terminal', key: 'dev' },
        sensitivity: 'secret',
        state: 'pending',
        at: AT,
        expiresAt: UNTIL,
      } as InputEvent,
      {
        id: GOOD,
        sessionId: 'f1',
        agendaItemId: 'A7',
        target: { kind: 'terminal', key: 'dev' },
        prompt: 'Password:',
        sensitivity: 'secret',
        fields: [{ id: 'pass', sensitivity: 'secret' }],
        submit: 'offer-owner',
        state: 'pending',
        raisedAt: AT,
        expiresAt: UNTIL,
      } as unknown as InputRequest,
    );
    folder.plant(InputSignInFiles, '{torn', torn);

    expect(await journal.ferrets()).toEqual(['f1']);
    expect((await journal.history(ALL)).map(event => event.requestId)).toEqual([GOOD]);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every(line => line.includes(torn) && !line.includes('{torn'))).toBe(true);
  });

  test('I113 should still fail closed for a torn file of the two older folders', async () => {
    const folder = new MemoryStateFolder();
    const journal = new InputStateJournal(
      folder.port([InputRequestFiles, InputSetFiles, InputSignInFiles]),
      async () => 'A7' as never,
      () => new Date(0).toISOString(),
    );
    folder.plant(InputSetFiles, '{torn', torn);

    await expect(journal.ferrets()).rejects.toThrow('input request record cannot be read');
  });
});
