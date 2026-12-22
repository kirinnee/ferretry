/**
 * ONE COPY, press by press (`CopyRun`): the offer must be from the picked machine, the bundle must be what was asked, a cancelled
 * passkey spends nothing and says so, a lost answer is NOT KNOWN and is never sent again, and the offer and the sealed copy are
 * never part of what the page draws.
 */
import { describe, expect, it } from 'bun:test';
import type { SecretImportResult } from '../../../contract/index.ts';
import { CopyRun, type RunPorts } from '../../../app/features/copy/copy-run.ts';
import {
  bundleOf,
  CIPHER_MARKER,
  DESK,
  dropped,
  FILE,
  HERE,
  iso,
  LAPTOP,
  LIST,
  listOf,
  NOW,
  offerOf,
  OPEN,
  OTHER_IMPORT_ID,
  Refused,
  SEAL,
  scripted,
  stepUp,
} from '../../support/app/copy-fixtures.ts';

const ENDS = { picked: DESK, pickedName: 'Home Desk', here: HERE } as const;
const ASK = { names: ['API_KEY'] };
const RESULT = {
  importId: offerOf().importId,
  sourceDaemonId: HERE,
  imported: ['API_KEY'],
  kept: [],
} as unknown as SecretImportResult;
const sealed = (patch: Record<string, unknown> = {}, bundle: Record<string, unknown> = {}) => ({
  bundle: bundleOf(bundle),
  names: ['API_KEY'],
  ...patch,
});

interface Setup {
  readonly run: CopyRun;
  readonly here: ReturnType<typeof scripted>;
  readonly target: ReturnType<typeof scripted>;
  readonly clock: { now: number };
  readonly pressed: { count: number };
}

function setup(
  routes: { here?: Record<string, unknown>; target?: Record<string, unknown> } = {},
  options: {
    ask?: RunPorts extends never ? never : { names: string[]; accounts?: { ids: string[]; seeds: boolean } };
    press?: RunPorts['press'];
  } = {},
): Setup {
  const here = scripted({ [SEAL]: sealed(), ...routes.here });
  const target = scripted({ [OPEN]: offerOf(), [FILE]: RESULT, [LIST]: listOf('API_KEY'), ...routes.target });
  const clock = { now: NOW };
  const pressed = { count: 0 };
  const run = new CopyRun(
    {
      here,
      target,
      ends: ENDS,
      now: () => clock.now,
      press:
        options.press ??
        (async act => {
          pressed.count += 1;
          return await act();
        }),
      targetAccounts: async () => ['GitHub · kirin'],
    },
    options.ask ?? ASK,
  );
  return { run, here, target, clock, pressed };
}

const noticeOf = (run: CopyRun): string => ('notice' in run.state ? (run.state.notice ?? '') : '');
const saysOf = (run: CopyRun): string => ('says' in run.state ? run.state.says : '');
const routesOf = (client: { calls: { route: string }[] }): string[] => client.calls.map(call => call.route);

describe('press 1: send', () => {
  it('opens the offer on the picked machine, seals on this one, and holds the copy for press 2', async () => {
    const { run, here, target } = setup();
    await run.send();
    expect(run.state).toMatchObject({ phase: 'sealed' });
    expect(routesOf(target)).toEqual([OPEN]);
    expect(target.calls[0]?.body).toEqual({ sourceDaemonId: HERE, names: ['API_KEY'] });
    expect(routesOf(here)).toEqual([SEAL]);
    expect(routesOf(target)).not.toContain(FILE);
  });

  it('never lets the offer or the sealed copy into what the page draws', async () => {
    const { run } = setup();
    await run.send();
    expect(JSON.stringify(run.state)).not.toContain(CIPHER_MARKER);
    expect(JSON.stringify(run.state)).not.toContain('BBBB');
    expect(JSON.stringify(run.state)).not.toContain('CCCC');
  });

  for (const [what, patch] of [
    ['another machine signed it', { daemonId: LAPTOP }],
    ['it is for another source machine', { sourceDaemonId: LAPTOP }],
    ['it names other secrets', { names: ['OTHER_KEY'] }],
    ['it names the secrets in another order', { names: ['API_KEY', 'DB_KEY'] }],
  ] as const) {
    it(`stops and sends nothing to this machine when ${what}`, async () => {
      const { run, here } = setup({ target: { [OPEN]: offerOf(patch) } });
      await run.send();
      expect(run.state.phase).toBe('stopped');
      expect(routesOf(here)).toEqual([]);
      expect(saysOf(run)).toContain('Nothing was sent');
    });
  }

  for (const [what, patch] of [
    ['it is for another offer', { importId: OTHER_IMPORT_ID }],
    ['it came from another machine', { sourceDaemonId: LAPTOP }],
    ['it is for another machine', { targetDaemonId: LAPTOP }],
    ['it carries other secrets', { names: ['OTHER_KEY'] }],
  ] as const) {
    it(`stops before the second step when the bundle's ${what}`, async () => {
      const { run, target } = setup({ here: { [SEAL]: sealed({}, patch) } });
      await run.send();
      expect(run.state.phase).toBe('stopped');
      await run.save();
      expect(routesOf(target)).toEqual([OPEN]);
    });
  }

  it('stops when the response names other secrets than the bundle', async () => {
    const { run } = setup({ here: { [SEAL]: sealed({ names: ['OTHER_KEY'] }) } });
    await run.send();
    expect(run.state.phase).toBe('stopped');
  });

  it('stops when the bundle carries accounts that were not ticked, or seeds that were not', async () => {
    const withAccounts = sealed(
      { accounts: ['GITHUB'] },
      { accounts: { ids: ['GITHUB'], seeds: false, nonce: 'n', ciphertext: 'c' } },
    );
    const a = setup({ here: { [SEAL]: withAccounts } });
    await a.run.send();
    expect(a.run.state.phase).toBe('stopped');

    const seeded = sealed(
      { accounts: ['GITHUB'] },
      { accounts: { ids: ['GITHUB'], seeds: true, nonce: 'n', ciphertext: 'c' } },
    );
    const b = setup(
      { here: { [SEAL]: seeded }, target: { [OPEN]: offerOf({ names: [] }) } },
      { ask: { names: [], accounts: { ids: ['GITHUB'], seeds: false } } },
    );
    await b.run.send();
    expect(b.run.state.phase).toBe('stopped');
  });

  it('accepts the accounts and the seeds exactly as ticked', async () => {
    const ask = { names: [], accounts: { ids: ['GITHUB', 'GOOGLE'], seeds: true } };
    const body = sealed(
      { names: [], accounts: ['GITHUB', 'GOOGLE'] },
      { names: [], accounts: { ids: ['GITHUB', 'GOOGLE'], seeds: true, nonce: 'n', ciphertext: 'c' } },
    );
    const { run, here } = setup({ here: { [SEAL]: body }, target: { [OPEN]: offerOf({ names: [] }) } }, { ask });
    await run.send();
    expect(run.state.phase).toBe('sealed');
    expect(here.calls[0]?.body).toMatchObject({ names: [], accounts: { ids: ['GITHUB', 'GOOGLE'], seeds: true } });
  });

  it('a cancelled passkey keeps the offer, spends nothing and says until when; pressing again does not open a second offer', async () => {
    let attempt = 0;
    const { run, target, here } = setup({
      here: {
        [SEAL]: () => {
          attempt += 1;
          return attempt === 1 ? stepUp() : sealed();
        },
      },
    });
    await run.send();
    expect(run.state.phase).toBe('ready');
    expect(noticeOf(run)).toContain('Nothing was sent');
    expect(noticeOf(run)).not.toContain('until');
    await run.send();
    expect(run.state.phase).toBe('sealed');
    expect(routesOf(target)).toEqual([OPEN]);
    expect(routesOf(here)).toEqual([SEAL, SEAL]);
  });

  it('a dismissed unlock on the other machine sends nothing', async () => {
    const { run, here } = setup({}, { press: async () => undefined });
    await run.send();
    expect(run.state.phase).toBe('ready');
    expect(noticeOf(run)).toContain('Nothing was sent');
    expect(routesOf(here)).toEqual([]);
  });

  it('says the daemon’s own sentence when it refuses, and never sends again by itself', async () => {
    const { run, here } = setup({ here: { [SEAL]: new Refused(409, 'import_spent', 'This offer was used already.') } });
    await run.send();
    expect(run.state.phase).toBe('stopped');
    expect(saysOf(run)).toContain('This offer was used already.');
    expect(routesOf(here)).toEqual([SEAL]);
  });

  it('a dropped connection while sealing is said as such, with nothing saved', async () => {
    const { run } = setup({ here: { [SEAL]: dropped() } });
    await run.send();
    expect(run.state.phase).toBe('stopped');
    expect(saysOf(run)).toContain('Nothing was saved');
  });

  it('a program error never puts its message on screen', async () => {
    const { run } = setup({ target: { [OPEN]: { not: 'an offer', secret: 'sk-live-0123456789' } } });
    await run.send();
    expect(run.state.phase).toBe('stopped');
    expect(JSON.stringify(run.state)).not.toContain('sk-live-0123456789');
  });
});

describe('press 2: save', () => {
  it('files the sealed copy on the picked machine once and answers the result in names', async () => {
    const { run, target } = setup();
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'done', result: RESULT });
    expect(routesOf(target)).toEqual([OPEN, FILE]);
    expect(target.calls[1]?.body).toMatchObject({ bundle: { importId: offerOf().importId } });
  });

  it('a second press after it is done sends nothing', async () => {
    const { run, target } = setup();
    await run.send();
    await run.save();
    await run.save();
    await run.send();
    expect(routesOf(target)).toEqual([OPEN, FILE]);
  });

  it('a cancelled passkey on the other machine keeps the copy usable and says nothing was saved', async () => {
    let attempt = 0;
    const { run, target } = setup({
      target: {
        [FILE]: () => {
          attempt += 1;
          return attempt === 1 ? stepUp() : RESULT;
        },
      },
    });
    await run.send();
    await run.save();
    expect(run.state.phase).toBe('sealed');
    expect(noticeOf(run)).toContain('Nothing was saved on Home Desk');
    expect(noticeOf(run)).not.toContain('until');
    await run.save();
    expect(run.state.phase).toBe('done');
    expect(routesOf(target)).toEqual([OPEN, FILE, FILE]);
  });

  it('answers the daemon’s own sentence for a part-way copy', async () => {
    const says = 'This copy stopped part-way: the secret store could not be written. Do not copy the accounts again.';
    const { run } = setup({ target: { [FILE]: new Refused(500, 'copy_incomplete', says) } });
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'partway', says });
  });

  const FACTS = {
    accounts: { filed: ['GITHUB'], notConfirmed: [], skipped: [{ id: 'GOOGLE', as: 'GOOGLE_2' }] },
    secrets: { held: [], notHeld: ['API_KEY'], notConfirmed: [] },
  };

  it('keeps the facts the daemon sent beside the sentence of a part-way copy', async () => {
    const { run } = setup({
      target: { [FILE]: new Refused(500, 'copy_incomplete', 'Stopped.', undefined, { incomplete: FACTS }) },
    });
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'partway', says: 'Stopped.', facts: FACTS as never });
  });

  it('ignores facts that do not have the shape: the sentence stands alone', async () => {
    const odd = { incomplete: { accounts: { filed: ['GITHUB'] }, secrets: 'sk-live-0123456789' } };
    const { run } = setup({ target: { [FILE]: new Refused(500, 'copy_incomplete', 'Stopped.', undefined, odd) } });
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'partway', says: 'Stopped.' });
  });

  it('LOST ANSWER: says it is not known, reads the other machine’s lists, and sends nothing again', async () => {
    const { run, target } = setup({ target: { [FILE]: dropped(), [LIST]: listOf('API_KEY') } });
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'unknown', here: { secrets: ['API_KEY'], accounts: undefined } });
    await run.save();
    expect(routesOf(target).filter(route => route === FILE)).toHaveLength(1);
    expect(routesOf(target)).toEqual([OPEN, FILE, LIST]);
  });

  it('CHECK AGAIN reads the other machine’s lists once more and sends nothing', async () => {
    let reads = 0;
    const { run, target } = setup({
      target: { [FILE]: dropped(), [LIST]: () => (++reads === 1 ? listOf() : listOf('API_KEY')) },
    });
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'unknown', here: { secrets: [], accounts: undefined } });
    await run.recheck();
    expect(run.state).toEqual({ phase: 'unknown', here: { secrets: ['API_KEY'], accounts: undefined } });
    expect(routesOf(target)).toEqual([OPEN, FILE, LIST, LIST]);
  });

  it('LOST ANSWER with accounts ticked also reads the other machine’s accounts', async () => {
    const ask = { names: [], accounts: { ids: ['GITHUB'], seeds: false } };
    const body = sealed(
      { names: [], accounts: ['GITHUB'] },
      { names: [], accounts: { ids: ['GITHUB'], seeds: false, nonce: 'n', ciphertext: 'c' } },
    );
    const { run } = setup(
      { here: { [SEAL]: body }, target: { [OPEN]: offerOf({ names: [] }), [FILE]: dropped(), [LIST]: listOf() } },
      { ask },
    );
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'unknown', here: { secrets: [], accounts: ['GitHub · kirin'] } });
  });

  it('LOST ANSWER whose read-back fails too says that, and is still not a failure or a success', async () => {
    const { run } = setup({ target: { [FILE]: dropped(), [LIST]: new Refused(500, 'broken', 'no') } });
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'unknown', here: { secrets: undefined, accounts: undefined } });
  });

  it('other refusals say the daemon’s sentence and nothing more', async () => {
    const { run } = setup({
      target: { [FILE]: new Refused(400, 'bundle_invalid', 'This copy cannot be opened here.') },
    });
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'stopped', says: 'This copy cannot be opened here.' });
  });

  it('a dismissed unlock keeps the sealed copy for another press', async () => {
    let first = true;
    const { run, target } = setup(
      {},
      {
        press: async act => {
          if (first) {
            first = false;
            return await act();
          }
          return undefined;
        },
      },
    );
    await run.send();
    await run.save();
    expect(run.state.phase).toBe('sealed');
    expect(noticeOf(run)).toContain('Nothing was saved');
    expect(routesOf(target)).toEqual([OPEN]);
  });
});

describe('an offer lives five minutes', () => {
  it('says it ran out, and forgets the copy, when the time passes before press 2', async () => {
    const { run, clock, target } = setup();
    await run.send();
    clock.now = NOW + 301_000;
    await run.save();
    expect(run.state).toEqual({ phase: 'expired', at: NOW + 300_000 });
    expect(routesOf(target)).toEqual([OPEN]);
  });

  it('the page’s own timer ends an idle offer without a press', async () => {
    const { run, clock } = setup();
    await run.send();
    clock.now = NOW + 300_000;
    expect(run.checkExpiry()).toBe(true);
    expect(run.state.phase).toBe('expired');
  });

  it('after a cancelled passkey the offer still runs out on time, and press 1 then sends nothing', async () => {
    const { run, clock, here } = setup({ here: { [SEAL]: stepUp() } });
    await run.send();
    clock.now = NOW + 400_000;
    await run.send();
    expect(run.state.phase).toBe('expired');
    expect(routesOf(here)).toEqual([SEAL]);
  });

  it('keeps no offer or copy once it has been dropped', async () => {
    const { run, target } = setup();
    await run.send();
    run.drop();
    await run.save();
    expect(routesOf(target)).toEqual([OPEN]);
    expect(iso(NOW)).toBe('2026-12-22T12:00:00.000Z');
  });
});

describe('a dropped run stays dropped', () => {
  const later = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => {
      resolve = r;
    });
    return { promise, resolve };
  };
  const tick = async (): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, 0));
  };

  it('dropped while the other machine is opening the offer: nothing is sent to this machine, nothing is stored', async () => {
    const offer = later<unknown>();
    const { run, here } = setup({ target: { [OPEN]: () => offer.promise } });
    const sending = run.send();
    await tick();
    run.drop();
    offer.resolve(offerOf());
    await sending;
    expect(routesOf(here)).toEqual([]);
    expect(run.state.phase).toBe('sending');
  });

  it('dropped while the other machine is opening the offer and it then fails: nothing is said', async () => {
    const offer = later<unknown>();
    const { run } = setup({ target: { [OPEN]: () => offer.promise } });
    const sending = run.send();
    await tick();
    run.drop();
    offer.resolve({ not: 'an offer' });
    await sending;
    expect(run.state.phase).toBe('sending');
  });

  it('dropped while this machine is locking the copy: it is not stored, and a save sends nothing', async () => {
    const seal = later<unknown>();
    const { run, target } = setup({ here: { [SEAL]: () => seal.promise } });
    const sending = run.send();
    await tick();
    await tick();
    run.drop();
    seal.resolve(sealed());
    await sending;
    expect(run.state.phase).toBe('sending');
    await run.save();
    expect(routesOf(target)).toEqual([OPEN]);
  });

  it('dropped while this machine is locking the copy and the lock fails: nothing is said', async () => {
    const seal = later<unknown>();
    const { run } = setup({ here: { [SEAL]: () => seal.promise } });
    const sending = run.send();
    await tick();
    await tick();
    run.drop();
    seal.resolve(new Refused(409, 'import_spent', 'x'));
    await sending;
    expect(run.state.phase).toBe('sending');
  });

  it('dropped while the unlock is asked: its answer is dropped unread', async () => {
    const unlock = later<undefined>();
    const { run, here } = setup({}, { press: () => unlock.promise as never });
    const sending = run.send();
    await tick();
    run.drop();
    unlock.resolve(undefined);
    await sending;
    expect(routesOf(here)).toEqual([]);
    expect(run.state.phase).toBe('sending');
  });

  it('dropped while the save is on its way: the answer is not stored or drawn', async () => {
    const answer = later<unknown>();
    const { run } = setup({ target: { [FILE]: () => answer.promise } });
    await run.send();
    const saving = run.save();
    await tick();
    run.drop();
    answer.resolve(RESULT);
    await saving;
    expect(run.state.phase).toBe('saving');
  });

  it('dropped while the save is on its way and it fails: nothing is read back or said', async () => {
    const answer = later<unknown>();
    const { run, target } = setup({ target: { [FILE]: () => answer.promise } });
    await run.send();
    const saving = run.save();
    await tick();
    run.drop();
    answer.resolve(dropped());
    await saving;
    expect(run.state.phase).toBe('saving');
    expect(routesOf(target)).toEqual([OPEN, FILE]);
  });

  it('dropped while the other machine’s lists are read: the read-back is not drawn, and the accounts are not read', async () => {
    const list = later<unknown>();
    const ask = { names: ['API_KEY'], accounts: { ids: ['GITHUB'], seeds: false } };
    const body = sealed(
      { accounts: ['GITHUB'] },
      { accounts: { ids: ['GITHUB'], seeds: false, nonce: 'n', ciphertext: 'c' } },
    );
    const { run, target } = setup(
      { here: { [SEAL]: body }, target: { [FILE]: dropped(), [LIST]: () => list.promise } },
      { ask },
    );
    await run.send();
    const saving = run.save();
    await tick();
    await tick();
    run.drop();
    list.resolve(listOf('API_KEY'));
    await saving;
    expect(run.state).toEqual({ phase: 'unknown', here: undefined });
    expect(routesOf(target)).toEqual([OPEN, FILE, LIST]);
  });

  it('dropped while it checks again: the new read-back is not drawn; a dropped run does not check at all', async () => {
    const list = later<unknown>();
    let reads = 0;
    const { run } = setup({ target: { [FILE]: dropped(), [LIST]: () => (++reads === 1 ? listOf() : list.promise) } });
    await run.send();
    await run.save();
    const checking = run.recheck();
    await tick();
    run.drop();
    list.resolve(listOf('API_KEY'));
    await checking;
    expect(run.state).toEqual({ phase: 'unknown', here: undefined });
    await run.recheck();
    expect(reads).toBe(2);
  });

  it('a press on a dropped run sends nothing', async () => {
    const { run, here, target } = setup();
    run.drop();
    await run.send();
    await run.save();
    expect(routesOf(here)).toEqual([]);
    expect(routesOf(target)).toEqual([]);
  });
});

describe('after press 2 only a real answer from the daemon is a refusal', () => {
  for (const [what, answer] of [
    ['an answer with a field this app does not know', { ...RESULT, extra: 1 }],
    ['a session error', Object.assign(new Error('x'), { name: 'RelaySessionError', code: 4400 })],
    [
      'a device refused in the middle of the request',
      new Refused(0, 'device_refused', 'This machine no longer accepts it.'),
    ],
  ] as const) {
    it(`${what} is not known, never “nothing was saved”`, async () => {
      const { run } = setup({ target: { [FILE]: answer } });
      await run.send();
      await run.save();
      expect(run.state.phase).toBe('unknown');
    });
  }

  it('a daemon refusal (status 400 or higher) is still a refusal', async () => {
    const { run } = setup({ target: { [FILE]: new Refused(400, 'bundle_invalid', 'No.') } });
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'stopped', says: 'No.' });
  });

  it('an offer that ran out is said so', async () => {
    const { run } = setup({ target: { [FILE]: new Refused(409, 'offer_expired', 'Ran out.') } });
    await run.send();
    await run.save();
    expect(run.state.phase).toBe('expired');
  });
});

describe('every way press 1 can end without a copy', () => {
  it('a cancelled unlock on the other machine sends nothing', async () => {
    const { run, here } = setup({ target: { [OPEN]: stepUp() } });
    await run.send();
    expect(run.state.phase).toBe('ready');
    expect(noticeOf(run)).toContain('Nothing was sent');
    expect(routesOf(here)).toEqual([]);
  });

  it('a dropped connection while the other machine opens the offer says nothing was sent', async () => {
    const { run } = setup({ target: { [OPEN]: dropped() } });
    await run.send();
    expect(saysOf(run)).toContain('Nothing was sent and nothing was copied');
  });

  it('a refusal while the other machine opens the offer says its sentence', async () => {
    const { run } = setup({ target: { [OPEN]: new Refused(403, 'grant_missing', 'Not allowed.') } });
    await run.send();
    expect(saysOf(run)).toContain('Home Desk said: Not allowed. Nothing was sent.');
  });

  it('an error that is no answer while the offer is opened says the program’s own words', async () => {
    const { run } = setup({ target: { [OPEN]: new Error('x') } });
    await run.send();
    expect(run.state.phase).toBe('stopped');
    expect(saysOf(run)).toContain('Something unexpected happened');
  });

  it('an offer the daemon says ran out, while locking, says it ran out', async () => {
    const { run } = setup({ here: { [SEAL]: new Refused(400, 'offer_expired', 'Ran out.') } });
    await run.send();
    expect(run.state.phase).toBe('expired');
  });

  it('an error that is no answer while locking says the program’s own words', async () => {
    const { run } = setup({ here: { [SEAL]: 'not a bundle' } });
    await run.send();
    expect(saysOf(run)).toContain('Something unexpected happened');
  });

  it('a read-back of the other machine’s accounts that fails says it could not read them', async () => {
    const ask = { names: [], accounts: { ids: ['GITHUB'], seeds: false } };
    const body = sealed(
      { names: [], accounts: ['GITHUB'] },
      { names: [], accounts: { ids: ['GITHUB'], seeds: false, nonce: 'n', ciphertext: 'c' } },
    );
    const here = scripted({ [SEAL]: body });
    const target = scripted({ [OPEN]: offerOf({ names: [] }), [FILE]: dropped(), [LIST]: listOf() });
    const run = new CopyRun(
      {
        here,
        target,
        ends: ENDS,
        now: () => NOW,
        press: async act => await act(),
        targetAccounts: async () => {
          throw new Error('no');
        },
      },
      ask,
    );
    await run.send();
    await run.save();
    expect(run.state).toEqual({ phase: 'unknown', here: { secrets: [], accounts: undefined } });
  });
});
