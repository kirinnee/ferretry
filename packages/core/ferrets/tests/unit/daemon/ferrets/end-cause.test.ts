import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { expect, test } from 'bun:test';
import {
  type FerretChangedPayload,
  type FerretEndCause,
  FerretEndCauseSchema,
  FerretSummarySchema,
  START_EXPLAINED_MAX,
} from '../../../../contract/index.ts';
import { T0 } from '../../../../contract/testing/index.ts';
import { summaryOf } from '../../../../daemon/lib/registry/registry.ts';
import { additivesFixture } from './additives-fixture.ts';

test('death cause: today’s words parse, anything else does not', () => {
  for (const cause of [
    { kind: 'tmux_crashed' },
    { kind: 'terminal_gone' },
    { kind: 'signal', signal: 9 },
    { kind: 'agent_crashed', exitCode: 2 },
    { kind: 'stopped' },
    { kind: 'completed' },
    { kind: 'start_failed' },
    { kind: 'clean_exit' },
  ])
    expect(FerretEndCauseSchema.safeParse(cause).success).toBe(true);
  expect(FerretEndCauseSchema.safeParse({ kind: 'oom' }).success).toBe(false);
  expect(FerretEndCauseSchema.safeParse({ kind: 'signal', signal: 0 }).success).toBe(false);
});

test('death cause: a start_failed may carry the harness sentence, bounded and never empty', () => {
  const parse = (explained: unknown) => FerretEndCauseSchema.safeParse({ kind: 'start_failed', explained }).success;
  expect(parse('Codex needs a network connection to start.')).toBe(true);
  expect(parse('x'.repeat(START_EXPLAINED_MAX))).toBe(true);
  expect(parse('x'.repeat(START_EXPLAINED_MAX + 1))).toBe(false);
  expect(parse('')).toBe(false);
  expect(FerretEndCauseSchema.safeParse({ kind: 'stopped', explained: 'no' }).success).toBe(false);
});

test('death cause: a stopped ferret says it was stopped; resuming clears it; a running ferret has none', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  expect((await f.service.get(f.id))?.cause).toBeUndefined();
  await f.service.stop(f.id, 'now');
  expect((await f.service.get(f.id))?.cause).toEqual({ kind: 'stopped' });
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  expect((await f.service.get(f.id))?.cause).toBeUndefined();
});

test('death cause: signal done ends the ferret as completed', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  await f.service.stop(f.id, 'now', 'done', { kind: 'completed' });
  expect((await f.service.get(f.id))?.cause).toEqual({ kind: 'completed' });
});

test('death cause: a launch that failed ends as start_failed, with the sentence it was answered with', async () => {
  const f = additivesFixture();
  f.ports.runner = () => undefined;
  const failed = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  expect(failed).toEqual({ ok: false, error: { code: 'runner_unavailable', reason: 'no runner plugin is on' } });
  expect((await f.service.get(f.id))?.cause).toEqual({ kind: 'start_failed', explained: 'no runner plugin is on' });
});

test('death cause: the summary schema carries it, and a later cause replaces the earlier one', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  await f.service.stop(f.id, 'now');
  const summary = (await f.service.get(f.id))!;
  expect(FerretSummarySchema.safeParse(summary).success).toBe(true);
  const record = f.registry.get(f.id)!;
  expect(summaryOf({ ...record, cause: { kind: 'signal', signal: 9 } }).cause).toEqual({ kind: 'signal', signal: 9 });
  expect(summaryOf({ ...record, stateAt: T0 }).cause).toEqual({ kind: 'stopped' });
});

test('death cause: adopting a live process clears a stopped ferret’s end cause; the cause is present only while stopped', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  await f.service.stop(f.id, 'now', 'done', { kind: 'completed' });
  expect((await f.service.get(f.id))?.cause).toEqual({ kind: 'completed' });
  const adopted = await f.service.attach(f.id, f.runner.adoptable(f.id), PERSON_ORIGIN);
  expect(adopted.ok).toBe(true);
  const summary = await f.service.get(f.id);
  expect(summary?.state).toBe('working');
  expect(summary?.cause).toBeUndefined();
  expect('cause' in f.registry.get(f.id)!).toBe(false);
});

/** The fixture's ferret, already stopped for `cause` (what the boot pass, a crash or a failed launch left it as). */
function stoppedFor(cause: FerretEndCause | undefined) {
  const f = additivesFixture();
  const { cause: _none, ...record } = f.registry.get(f.id)!;
  f.registry.put({ ...record, state: 'stopped', ...(cause === undefined ? {} : { cause }) });
  const changes: FerretChangedPayload[] = [];
  f.ports.changed = change => changes.push(change);
  return { ...f, changes };
}

const FAILED: readonly FerretEndCause[] = [
  { kind: 'terminal_gone' },
  { kind: 'tmux_crashed' },
  { kind: 'signal', signal: 9 },
  { kind: 'agent_crashed', exitCode: 2 },
  { kind: 'start_failed' },
];

/**
 * BG-043: Ferrets (`FAILED_ENDS` in `service.ts`) and the Warden (`FAILED_ENDS` in `warden/daemon/fleet.ts`) each keep
 * their own copy of which end causes are a death nobody chose, and a drift is the R1 major again (a ferret the Warden
 * calls failed that a stop does not write over, or the reverse). Each side pins the SAME partition below, and the
 * Warden's twin is `warden/tests/unit/fleet-ferrets.test.ts` ("BG-043"): the record typed per kind means a new end
 * cause fails to compile until it is placed on one side.
 */
const END_CAUSE_SAMPLES = {
  tmux_crashed: { kind: 'tmux_crashed' },
  terminal_gone: { kind: 'terminal_gone' },
  signal: { kind: 'signal', signal: 9 },
  agent_crashed: { kind: 'agent_crashed', exitCode: 2 },
  start_failed: { kind: 'start_failed' },
  stopped: { kind: 'stopped' },
  completed: { kind: 'completed' },
  clean_exit: { kind: 'clean_exit' },
  login_ended: { kind: 'login_ended' },
} as const satisfies Record<FerretEndCause['kind'], FerretEndCause>;
const FAILED_KINDS: readonly FerretEndCause['kind'][] = [
  'tmux_crashed',
  'terminal_gone',
  'signal',
  'agent_crashed',
  'start_failed',
  // Not a death owed a revive (the Warden reads it as its own status), but a stop of such a ferret is the caller's decision.
  'login_ended',
];

test('BG-043 every end cause is classified, and the failed five plus login_ended are the ones a later stop is written over', async () => {
  expect(Object.keys(END_CAUSE_SAMPLES).toSorted()).toEqual(
    FerretEndCauseSchema.options.map(o => o.shape.kind.value).toSorted(),
  );
  for (const cause of Object.values(END_CAUSE_SAMPLES) as FerretEndCause[]) {
    const f = stoppedFor(cause);
    await f.service.stop(f.id, 'now', 'again');
    const writtenOver = f.changes.length === 1;
    expect([cause.kind, writtenOver]).toEqual([cause.kind, FAILED_KINDS.includes(cause.kind)]);
  }
});

for (const failed of FAILED)
  for (const how of ['polite', 'now'] as const)
    test(`W2-a death cause: a ${how} stop of a ferret that ended ${failed.kind} is the caller's decision and is written over it`, async () => {
      const f = stoppedFor(failed);
      await f.service.stop(f.id, how, 'the owner said so');
      expect((await f.service.get(f.id))?.cause).toEqual({ kind: 'stopped' });
      expect(f.registry.get(f.id)?.state).toBe('stopped');
      expect(f.history).toEqual([{ type: 'session.stopped', data: { reason: 'the owner said so' } }]);
      expect(f.changes).toEqual([{ ferret: f.id, state: 'stopped', previous: 'stopped', change: 'stopped' }]);
    });

test("W2-a death cause: another plugin's stop (the port) and a `signal done` are written over terminal_gone too", async () => {
  const port = stoppedFor({ kind: 'terminal_gone' });
  await port.api.stop(port.id, 'polite');
  expect((await port.service.get(port.id))?.cause).toEqual({ kind: 'stopped' });
  expect(port.history).toEqual([{ type: 'session.stopped', data: { reason: 'stopped by client' } }]);
  const done = stoppedFor({ kind: 'terminal_gone' });
  await done.service.stop(done.id, 'now', 'done', { kind: 'completed' });
  expect((await done.service.get(done.id))?.cause).toEqual({ kind: 'completed' });
});

for (const decided of [{ kind: 'stopped' }, { kind: 'completed' }, { kind: 'clean_exit' }, undefined] as const)
  test(`W2-a death cause: a stop of a ferret that already ended ${decided?.kind ?? 'with no cause'} changes nothing`, async () => {
    const f = stoppedFor(decided);
    const before = f.registry.get(f.id);
    await f.service.stop(f.id, 'now', 'again');
    expect(f.registry.get(f.id)).toEqual(before!);
    expect(f.history).toEqual([]);
    expect(f.changes).toEqual([]);
  });
