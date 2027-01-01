import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { PasskeyCeremonyError } from '@ferretry/app';
import { signedChallenge } from '@ferretry/plugin-remotes/contract';
import { sayReaches, sayYes, sentenceOf } from '../../../app/lib/yes.ts';
import type { Answered, OpenAsk, PressAnswer, ReachesAnswer, WorkerCard } from '../../../contract/index.ts';
import { fakePasskeys } from '../../support/passkeys.ts';
import { OFFICE, WILLOW } from '../../support/world.ts';

/** What is signed, what is sent and what is said, without the page around it. The card's own rows are in `ask-card.test.tsx`. */
const had = (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential;
beforeAll(() => Object.assign(globalThis, { PublicKeyCredential: class {} }));
afterAll(() => Object.assign(globalThis, { PublicKeyCredential: had }));

const WORKER: WorkerCard = {
  id: OFFICE,
  name: 'lab-box',
  itself: 'office-box',
  user: 'deploy',
  reaches: 'office network',
  can: ['run'],
} as WorkerCard;
const SAYS = { id: OFFICE, name: 'office-box', user: 'deploy', reaches: 'office network' };
const NUMBER = 'number0000000001';
const TAKEN = Buffer.from('the-id').toString('base64url');
const TAKE_ANOTHER = 'Press again and take the one named “Ferretry, worker computers”.';

function machine(answers: { press?: PressAnswer; comes: Answered | ReachesAnswer }) {
  const calls: { route: string; params?: unknown; body?: Record<string, unknown> }[] = [];
  const client = {
    call: async (route: string, init?: { params?: unknown; body?: Record<string, unknown> }) => {
      calls.push({ route, params: init?.params, body: init?.body ?? {} });
      return route.endsWith('/press')
        ? (answers.press ?? { kind: 'number', number: NUMBER, worker: SAYS })
        : answers.comes;
    },
  };
  return { client: client as never, calls };
}

describe('the line of what a computer reaches', () => {
  const NEXT = 'office network and the printer';

  test('is signed with the line until now and the new one, and kept: one press, one prompt', async () => {
    const { client, calls } = machine({ comes: { kind: 'kept' } });
    const passkeys = fakePasskeys();
    expect(await sayReaches(client, passkeys.ports, WORKER, NEXT)).toEqual({ kind: 'done' });
    // The name it calls itself is signed, not the one it was added under.
    const words = { for: 'reaches', worker: OFFICE, number: NUMBER, name: 'office-box', user: 'deploy' } as const;
    expect(passkeys.asked.map(({ challenge }) => challenge)).toEqual([
      new Uint8Array(await signedChallenge({ ...words, reaches: 'office network', next: NEXT })),
    ]);
    const [drawn, kept] = calls;
    expect(calls.map(({ route }) => route)).toEqual([
      'POST /v1/worker-access/workers/:worker/press',
      'POST /v1/worker-access/workers/:worker/reaches',
    ]);
    expect(kept).toMatchObject({ params: { worker: OFFICE }, body: { next: NEXT, press: drawn?.body?.press } });
    expect(Object.keys((kept?.body?.proof ?? {}) as object).sort()).toEqual([
      'authenticatorData',
      'clientDataJSON',
      'signature',
    ]);
    // The computer took it, so this is the passkey the next prompt offers.
    expect(passkeys.kept()).toEqual({ id: TAKEN });
  });

  test('no number, no prompt: what the machine said is what is shown', async () => {
    const refused = { kind: 'refused', sentence: 'That computer is not connected.' } as const;
    const { client, calls } = machine({ press: refused, comes: { kind: 'kept' } });
    const passkeys = fakePasskeys();
    expect(await sayReaches(client, passkeys.ports, WORKER, NEXT)).toEqual(refused);
    expect([calls.length, passkeys.asked]).toEqual([1, []]);
  });

  test.each([
    ['name', { name: 'another-box' }],
    ['user', { user: 'root' }],
    ['line', { reaches: 'production too' }],
    ['id', { id: 'fy_device_id_BBBBBBBBBBBBBBBBBBBBBB' }],
  ])('a computer whose %s is another one since it was read: nothing is signed', async (_, other) => {
    const press = { kind: 'number', number: NUMBER, worker: { ...SAYS, ...other } } as PressAnswer;
    const { client, calls } = machine({ press, comes: { kind: 'kept' } });
    const passkeys = fakePasskeys();
    expect(await sayReaches(client, passkeys.ports, WORKER, NEXT)).toEqual({
      kind: 'moved',
      sentence: 'lab-box says something else of itself now. Read it again, then press again.',
    });
    expect([calls.length, passkeys.asked]).toEqual([1, []]);
  });

  test('the computer does not know the passkey: it is said, and the next prompt offers every one', async () => {
    const sentence = 'office-box did not accept that passkey.';
    const { client } = machine({ comes: { kind: 'refused', sentence, byWorker: true } });
    const passkeys = fakePasskeys({ kept: { id: 'b25l' } });
    expect(await sayReaches(client, passkeys.ports, WORKER, NEXT)).toEqual({
      kind: 'refused',
      sentence: `${sentence} ${TAKE_ANOTHER}`,
    });
    expect(passkeys.kept()).toEqual({ id: 'b25l', offerAll: true });
  });

  test('a no that is not the computer’s own says nothing of the passkey, and it stays the one that is offered', async () => {
    const sentence = 'That computer did not answer.';
    const { client } = machine({ comes: { kind: 'refused', sentence } });
    const passkeys = fakePasskeys({ kept: { id: 'b25l' } });
    expect(await sayReaches(client, passkeys.ports, WORKER, NEXT)).toEqual({ kind: 'refused', sentence });
    expect(passkeys.kept()).toEqual({ id: 'b25l' });
  });
});

describe('a yes', () => {
  const ASK = { ask: 'A1', ferret: WILLOW, worker: WORKER, why: 'Read the log.' } as OpenAsk;

  test('no number, no prompt: what the machine said is what is shown', async () => {
    const refused = { kind: 'refused', sentence: 'That computer is not connected.' } as const;
    const { client, calls } = machine({ press: refused, comes: { kind: 'allowed', until: 1 } });
    const passkeys = fakePasskeys();
    expect(await sayYes(client, passkeys.ports, ASK, 60)).toEqual(refused);
    expect([calls.length, passkeys.asked]).toEqual([1, []]);
  });

  test('it was answered elsewhere meanwhile: it allowed nothing, and the passkey is not remembered for it', async () => {
    const { client, calls } = machine({ comes: { kind: 'gone' } });
    const passkeys = fakePasskeys();
    expect(await sayYes(client, passkeys.ports, ASK, 60)).toEqual({ kind: 'gone' });
    expect(calls).toHaveLength(2);
    expect(passkeys.kept()).toBeUndefined();
  });
});

describe('what is said when it went wrong', () => {
  const at = 'https://app.example';
  const closed = new PasskeyCeremonyError('cancelled', { name: 'NotAllowedError', message: 'The operation timed out' });
  const refused = new PasskeyCeremonyError('insecure-origin', { name: 'SecurityError', message: 'Bad address' });

  test('the prompt closed: the page’s own words, where it has some', () => {
    expect(sentenceOf(closed, at, 'Nothing is allowed.')).toBe('Nothing is allowed.');
  });

  test('any other end of the prompt is told as it is, and the page’s words for a closed one are not', () => {
    const said = sentenceOf(refused, at, 'Nothing is allowed.');
    expect(said).toContain(`The browser refused a passkey at ${at}.`);
    expect(said).not.toContain('Nothing is allowed.');
    expect(said).not.toContain('The browser said');
  });

  test('a page with no words of its own shows what the browser said', () => {
    expect(sentenceOf(closed, at)).toContain('The browser said: NotAllowedError: The operation timed out.');
  });

  test('an error keeps its sentence, and a throw without one is a machine that did not answer', () => {
    expect(sentenceOf(new Error('That computer is away.'), at, 'Nothing is allowed.')).toBe('That computer is away.');
    expect(sentenceOf('odd', at)).toBe('The machine did not answer.');
  });
});
