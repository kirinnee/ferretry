import { expect, test } from 'bun:test';
import { instantFromEpochMs, type Instant } from '@ferretry/std';
import {
  compatibleProcess,
  withIdleFence,
  type ProcessCandidate,
  type ProcessRecord,
} from '../../../daemon/lib/attempts/process-proof.ts';
import { exactCohorts } from '../../../daemon/lib/attempts/exact-cohorts.ts';

const at = instantFromEpochMs;
const a: ProcessCandidate = { processIdentity: 'old', handedAt: at(100) };
const b: ProcessCandidate = { processIdentity: 'new', handedAt: at(200) };
const proof = (time: number): ProcessRecord => ({ processIdentity: 'new', at: at(time) });
const groups = (candidates: readonly ProcessCandidate[], records: readonly ProcessRecord[]) =>
  exactCohorts(
    candidates.map((_, index) => ({ sendId: `s${index}`, ready: true })),
    records.map((record, index) => ({
      recordId: `r${index}`,
      sendIds: candidates.flatMap((candidate, send) => (compatibleProcess(candidate, record) ? [`s${send}`] : [])),
    })),
  );

test('before an idle border, different processes still share a possible inherited queue record', () => {
  expect(groups([a, b], [proof(201)])[0]!.assignment).toBeUndefined();
  expect(groups([a, b], [proof(201), proof(202)])[0]!.assignment!.size).toBe(2);
});

test('an idle seen later never reassigns an earlier ambiguous record', () => {
  const fenced = { ...a, idleFences: [{ processIdentity: 'new', at: at(250) }] };
  expect(groups([fenced, b], [proof(201)])[0]!.assignment).toBeUndefined();
  expect(groups([fenced, b], [proof(250)])[0]!.assignment).toBeUndefined();
  expect(groups([fenced, b], [proof(251)])[0]!.assignment).toEqual(new Map([['s1', 'r0']]));
  expect(groups([fenced, b], [proof(201), proof(251)])[0]!.assignment!.size).toBe(2);
});

test('a positive look before B is handed makes its own later record unique at once', () => {
  const fenced = { ...a, idleFences: [{ processIdentity: 'new', at: at(150) }] };
  expect(groups([fenced, b], [proof(201)])[0]!.assignment).toEqual(new Map([['s1', 'r0']]));
});

test('three lost older continues do not poison a fourth after a positive idle look', () => {
  const old = Array.from({ length: 3 }, () => ({ ...a, idleFences: [{ processIdentity: 'new', at: at(150) }] }));
  expect(groups([...old, b], [proof(201)])[0]!.assignment).toEqual(new Map([['s3', 'r0']]));
});

test('copied history proves its old candidate or nobody, never a later hand', () => {
  expect(groups([a, b], [proof(100)])[0]!.assignment).toEqual(new Map([['s0', 'r0']]));
  expect(groups([a, b], [proof(99)])).toEqual([]);
  expect(groups([b], [proof(100)])).toEqual([]);
});

test('same or unknown process identities never separate on an idle fence', () => {
  const fences = [{ processIdentity: 'new', at: at(150) }];
  for (const [candidate, record] of [
    [{ ...b, idleFences: fences }, proof(201)],
    [{ ...a, processIdentity: undefined, idleFences: fences }, proof(201)],
    [{ ...a, idleFences: fences }, { at: at(201) }],
  ] as const)
    expect(compatibleProcess(candidate, record)).toBe(true);
});

test('a process-fenced record without its own time proves nothing by words', () => {
  expect(compatibleProcess(a, { processIdentity: 'old' })).toBe(false);
  expect(compatibleProcess(a, {})).toBe(false);
  expect(compatibleProcess({}, { processIdentity: 'new' })).toBe(false);
  expect(compatibleProcess({}, {})).toBe(true);
});

test('a fence names one process only; a late record from the old process remains compatible', () => {
  const fenced = { ...a, idleFences: [{ processIdentity: 'new', at: at(150) }] };
  expect(compatibleProcess(fenced, { processIdentity: 'old', at: at(300) })).toBe(true);
  expect(compatibleProcess(fenced, { processIdentity: 'another', at: at(300) })).toBe(true);
});

test('idle borders are stable and bounded; overflow retains ambiguity for unrecorded processes', () => {
  const first = withIdleFence(undefined, { processIdentity: 'new', at: at(150) });
  expect(withIdleFence(first, { processIdentity: 'new', at: at(250) })).toBe(first);
  const full = Array.from({ length: 32 }, (_, index) => ({ processIdentity: `p${index}`, at: at(150) }));
  expect(withIdleFence(full, { processIdentity: 'overflow', at: at(150) })).toBe(full);
  expect(compatibleProcess({ ...a, idleFences: full }, { processIdentity: 'overflow', at: at(300) })).toBe(true);
});

test('invalid times are unknown; an invalid idle time never excludes an old candidate', () => {
  const invalid = 'invented-invalid-time' as Instant;
  expect(compatibleProcess(a, { at: invalid })).toBe(false);
  expect(compatibleProcess({ ...a, handedAt: invalid }, proof(201))).toBe(false);
  expect(compatibleProcess({ ...a, idleFences: [{ processIdentity: 'new', at: invalid }] }, proof(201))).toBe(true);
  expect(withIdleFence(undefined, { processIdentity: 'new', at: invalid })).toBeUndefined();
  const prior = [{ processIdentity: 'new', at: at(150) }];
  expect(withIdleFence(prior, { processIdentity: 'other', at: invalid })).toBe(prior);
});

test('a FIFO border excludes only later positions of the same source AND real process', () => {
  const candidate = { ...a, processId: 'invented-source', sourceClosedAfter: 5 };
  const own = { processIdentity: 'old', at: at(200), processId: 'invented-source', position: 6 };
  expect(compatibleProcess(candidate, own)).toBe(false);
  expect(compatibleProcess(candidate, { ...own, position: 5 })).toBe(true);
  expect(compatibleProcess(candidate, { ...own, processIdentity: 'new' })).toBe(true);
  expect(compatibleProcess(candidate, { ...own, processIdentity: undefined })).toBe(true);
  expect(compatibleProcess(candidate, { ...own, processId: 'another-source' })).toBe(true);
  expect(compatibleProcess(candidate, { ...own, position: undefined })).toBe(true);
  expect(compatibleProcess({ ...candidate, processId: undefined }, own)).toBe(true);
});
