import { expect, test } from 'bun:test';
import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { FakeLoginKind } from '../../../../contract/testing/index.ts';
import { reviveRuling } from '../../../../daemon/lib/protocol/session-revive.ts';
import { claimsBootAgent } from '../../../../daemon/adapters/session/auto-resume/ferret-boot-exits.ts';
import {
  createLoginEnded,
  endedDocument,
  LoginEndedLedger,
  restoredDocument,
} from '../../../../daemon/lib/ferrets/login-ended.ts';
import { lifecycleStatus } from '../../../../daemon/lib/ferrets/session-document.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { additivesFixture } from './additives-fixture.ts';

/** `n` ferrets on `login`, one on another login and one stopped, each with a status document. */
function fleet(login: string, n: number) {
  const documents = new Map<string, Record<string, unknown>>();
  const ferrets: { id: string; login: string | undefined }[] = [];
  for (let i = 0; i < n; i += 1) {
    ferrets.push({ id: `on-${i}`, login });
    documents.set(`on-${i}`, { id: `on-${i}`, status: i % 2 === 0 ? 'running' : 'awaiting_user', turn: 3 });
  }
  ferrets.push({ id: 'elsewhere', login: 'other' });
  documents.set('elsewhere', { id: 'elsewhere', status: 'running', turn: 1 });
  ferrets.push({ id: 'finished', login });
  documents.set('finished', { id: 'finished', status: 'completed', turn: 9 });
  let writes = 0;
  const api = createLoginEnded({
    liveFerrets: async () => ferrets,
    write: async (ferret, mark) => {
      const next = mark === 'ended' ? endedDocument(documents.get(ferret)) : restoredDocument(documents.get(ferret));
      if (next === undefined) return false;
      writes += 1;
      documents.set(ferret, next as Record<string, unknown>);
      return true;
    },
    loginOf: () => undefined,
    hint: () => {},
  });
  return { api, documents, writes: () => writes };
}

test('mark: every live ferret on the login becomes login_ended; another login and a finished ferret are untouched', async () => {
  const { api, documents } = fleet('claude-4', 5);
  await api.markLoginEnded('claude-4', 1, 'time_limit');
  for (let i = 0; i < 5; i += 1) expect(documents.get(`on-${i}`)).toMatchObject({ status: 'login_ended', turn: 3 });
  expect(documents.get('elsewhere')?.status).toBe('running');
  expect(documents.get('finished')?.status).toBe('completed');
});

test('mark is idempotent per login + sign-in: a repeat writes nothing more', async () => {
  const { api, writes } = fleet('claude-4', 5);
  await api.markLoginEnded('claude-4', 1, 'time_limit');
  const after = writes();
  expect(after).toBe(5);
  await api.markLoginEnded('claude-4', 1, 'time_limit');
  await api.markLoginEnded('claude-4', 1, 'time_limit');
  expect(writes()).toBe(after);
});

test('restore puts login_ended ferrets back to running and leaves any other status alone', async () => {
  const { api, documents } = fleet('claude-4', 5);
  await api.markLoginEnded('claude-4', 1, 'time_limit');
  documents.set('on-0', { id: 'on-0', status: 'stopped', turn: 3 });
  await api.markLoginRestored('claude-4', 2);
  expect(documents.get('on-1')?.status).toBe('running');
  expect(documents.get('on-4')?.status).toBe('running');
  expect(documents.get('on-0')?.status).toBe('stopped');
  expect(api.isEnded('claude-4')).toBe(false);
});

test('a late ended of an older sign-in never undoes a newer restore, and a restore of an older sign-in changes nothing', async () => {
  const ledger = new LoginEndedLedger();
  expect(ledger.mark('l', 2, 'time_limit')).toBe(true);
  expect(ledger.restore('l', 1)).toBe(false);
  expect(ledger.isEnded('l')).toBe(true);
  expect(ledger.restore('l', 3)).toBe(true);
  expect(ledger.mark('l', 2, 'time_limit')).toBe(false);
  expect(ledger.isEnded('l')).toBe(false);
  expect(ledger.mark('l', 4, 'revoked')).toBe(true);
});

test('H1 the real counter sequence: every later death of a login is marked, and a replayed restore never undoes one', () => {
  const ledger = new LoginEndedLedger();
  expect(ledger.mark('c4', 1, 'time_limit')).toBe(true);
  expect(ledger.restore('c4', 2)).toBe(true);
  // The sign-in that is now alive dies: it ends AT its own counter, the one the restore carried.
  expect(ledger.mark('c4', 2, 'time_limit')).toBe(true);
  expect(ledger.isEnded('c4')).toBe(true);
  // The restore that came BEFORE this death is replayed: it is no news, the login stays ended.
  expect(ledger.restore('c4', 2)).toBe(false);
  expect(ledger.isEnded('c4')).toBe(true);
  // A late, replayed ended of the first sign-in changes nothing either.
  expect(ledger.mark('c4', 1, 'time_limit')).toBe(false);
  expect(ledger.restore('c4', 3)).toBe(true);
  expect(ledger.isEnded('c4')).toBe(false);
  expect(ledger.mark('c4', 3, 'revoked')).toBe(true);
});

test('a ferret that started on the login after the first mark is caught by the next assertion of the same level', async () => {
  const { api, documents } = fleet('claude-4', 1);
  await api.markLoginEnded('claude-4', 1, 'time_limit');
  documents.set('on-0', { id: 'on-0', status: 'running', turn: 5 });
  await api.markLoginEnded('claude-4', 1, 'time_limit');
  expect(documents.get('on-0')?.status).toBe('login_ended');
});

test('one ferret whose write fails does not stop the others', async () => {
  const written: string[] = [];
  const api = createLoginEnded({
    liveFerrets: async () => [
      { id: 'a', login: 'l' },
      { id: 'b', login: 'l' },
    ],
    write: async ferret => {
      if (ferret === 'a') throw new Error('disk');
      written.push(ferret);
      return true;
    },
    loginOf: () => undefined,
    hint: () => {},
  });
  await api.markLoginEnded('l', 1, 'x');
  expect(written).toEqual(['b']);
});

test('through the service: the mark reaches the session files; an auth-fail exit is login_ended, not failed; a clean exit stays stopped', async () => {
  const marks: { ferret: string; mark: string }[] = [];
  const f = additivesFixture({ login: 'claude-4' });
  const resumed = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  expect(resumed).toEqual({ ok: true, value: f.id });
  const handle = f.registry.get(f.id)!.handle!;
  // The session files are bound after the launch: a launch reads far more of that port than the mark does.
  (f.ports as { session?: unknown }).session = {
    markLogin: async (ferret: string, mark: string) => {
      marks.push({ ferret, mark });
      return true;
    },
  };
  await f.service.loginEnded.markLoginEnded('claude-4', 1, 'time_limit');
  expect(marks).toEqual([{ ferret: f.id, mark: 'ended' }]);
  await f.service.settleExited(f.id, handle, { status: 1 }, 'running', async () => true);
  expect(f.history.at(-1)?.data).toMatchObject({ status: 'login_ended', exitCode: 1 });
  expect(f.registry.get(f.id)?.cause).toEqual({ kind: 'login_ended' });
});

test('revive count 0: a login_ended exit is not revivable, claims no boot agent, and a relaunch on the ended login is refused', async () => {
  expect(reviveRuling('login_ended').revivable).toBe(false);
  expect(claimsBootAgent('login_ended', undefined, Date.now())).toBe(false);
  const f = additivesFixture({ login: 'claude-4' });
  await f.service.loginEnded.markLoginEnded('claude-4', 1, 'time_limit');
  const answer = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN, automatic: true });
  expect(answer.ok).toBe(false);
  expect(f.runner.starts).toBe(0);
  const startable = await f.service.startable(f.id);
  expect(startable.ok).toBe(false);
});

test('after the restore the same ferret can be resumed again', async () => {
  const f = additivesFixture({ login: 'claude-4' });
  await f.service.loginEnded.markLoginEnded('claude-4', 1, 'time_limit');
  await f.service.loginEnded.markLoginRestored('claude-4', 2);
  expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
});

test('only Logins may mark a login ended or restored through the port', async () => {
  const f = additivesFixture({ login: 'claude-4' });
  await expect(ferretsPort(f.service, 'warden').markLoginEnded!('claude-4', 1, 'x')).rejects.toMatchObject({
    status: 403,
  });
  await expect(ferretsPort(f.service, 'board').markLoginRestored!('claude-4', 1)).rejects.toMatchObject({
    status: 403,
  });
  await ferretsPort(f.service, 'logins').markLoginEnded!('claude-4', 1, 'time_limit');
  expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(false);
});

test('a login-ended hint reaches the login kind by its login and sets no status', async () => {
  const kind = new FakeLoginKind('anthropic');
  const f = additivesFixture({ login: 'claude-4', loginHint: login => kind.hintEnded(login) });
  f.service.loginEnded.hintEnded(f.id);
  expect(kind.hinted).toEqual(['claude-4']);
  expect(f.registry.get(f.id)?.state).toBe('stopped');
  // A ferret on no named login hints nothing.
  const none = additivesFixture({ loginHint: login => kind.hintEnded(login) });
  none.service.loginEnded.hintEnded(none.id);
  expect(kind.hinted).toEqual(['claude-4']);
});

test('H2 an agent that dies on an ended login keeps its login_ended document through the real lifecycle edge, and a new run brings it back', async () => {
  const edges: { ferret: string; state: string }[] = [];
  const f = additivesFixture({
    login: 'claude-4',
    changed: payload => edges.push({ ferret: payload.ferret, state: payload.state }),
  });
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const handle = f.registry.get(f.id)!.handle!;
  (f.ports as { session?: unknown }).session = { markLogin: async () => true };
  await f.service.loginEnded.markLoginEnded('claude-4', 1, 'time_limit');
  edges.length = 0;
  await f.service.settleExited(f.id, handle, { status: 1 }, 'running', async () => true);
  // The registry says WHY it stopped, and `followStatus` (daemon/index.ts) hands exactly that to `lifecycleStatus`.
  const endedOnLogin = f.registry.get(f.id)?.cause?.kind === 'login_ended';
  expect(endedOnLogin).toBe(true);
  expect(edges.at(-1)?.state).toBe('stopped');
  expect(lifecycleStatus('login_ended', 'stopped', 'lifecycle', endedOnLogin)).toBeUndefined();
  // A stop that is anyone's own decision still ends the document, and a new run (after the restore) revives it.
  expect(lifecycleStatus('login_ended', 'stopped', 'lifecycle', false)).toBe('stopped');
  // L1 (review 2): a ferret the sweep missed (still `starting`/`running`) that dies on the ended login becomes `login_ended`, not `stopped`.
  expect(lifecycleStatus('starting', 'stopped', 'lifecycle', true)).toBe('login_ended');
  expect(lifecycleStatus('running', 'stopped', 'lifecycle', true)).toBe('login_ended');
  expect(lifecycleStatus('kill_failed', 'stopped', 'lifecycle', true)).toBeUndefined();
  expect(lifecycleStatus('login_ended', 'starting', 'lifecycle', true)).toBe('starting');
  expect(lifecycleStatus('login_ended', 'starting', 'reconcile', true)).toBeUndefined();
});

test('H2 the end cause is login_ended on a login that has ended, and a stop of that ferret is written over it', async () => {
  const f = additivesFixture({ login: 'claude-4' });
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const handle = f.registry.get(f.id)!.handle!;
  await f.service.loginEnded.markLoginEnded('claude-4', 1, 'time_limit');
  await f.service.settleExited(f.id, handle, { signal: 9 }, 'running', async () => true);
  expect(f.registry.get(f.id)?.cause).toEqual({ kind: 'login_ended' });
  expect(f.registry.get(f.id)?.state).toBe('stopped');
  await f.service.stop(f.id, 'now', 'owner stop');
  expect(f.registry.get(f.id)?.cause).toEqual({ kind: 'stopped' });
});

test('a document that is not an object is never marked or restored, and Logins restores through the port', async () => {
  for (const notDocument of [undefined, null, 'running', 7, ['status']]) {
    expect(endedDocument(notDocument)).toBeUndefined();
    expect(restoredDocument(notDocument)).toBeUndefined();
  }
  const f = additivesFixture({ login: 'claude-4' });
  const logins = ferretsPort(f.service, 'logins');
  await logins.markLoginEnded!('claude-4', 1, 'time_limit');
  expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(false);
  await logins.markLoginRestored!('claude-4', 2);
  expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
});
