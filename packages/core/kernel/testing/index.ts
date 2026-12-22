/**
 * `@ferretry/kernel/testing` — the test host (§3.9, §7.8), the carrier and tool conformance suites, and the descriptor
 * parity harness. Imported only by tests and `contract/testing` (`context-imports`).
 *
 *   const host = await testHost({ plugins: [board], fakes: { asks: fakeAsks() }, clock: fixedClock('2026-11-06T09:00:00Z') });
 *   await host.request('POST', '/v1/board/cards/F12/move', { body: { lane: 'try-it' }, as: ferret('F12-holder') });
 *   host.crashAfterNextWrite();
 */
export { type ActRecord, TestMintedIds, testActRunner } from './act.ts';
export {
  type StandInStanding,
  type TestCaller,
  anonymous,
  device,
  ferret,
  member,
  guest,
  owner,
  ownerWithPasskey,
  standInAdmission,
  testArrival,
  testPrincipal,
  warden,
} from './admission.ts';
export {
  type CarrierHarness,
  type CarrierPeer,
  RecordingLink,
  RecordingSessionLayer,
  carrierConformance,
  type CarrierSuiteOptions,
  SUITE_SESSION_ID,
  suiteFrame,
} from './carrier-suite.ts';
export { type DrivenClock, fixedClock } from './clock.ts';
export { type SettledPromise, settled } from './settled.ts';
export { BusEngine, type Admission, type EngineMethod, type RawHandler, type SizedTransport } from '../bus/index.ts';
export {
  HELLO,
  IDENTITY,
  MemoryTransport,
  OTHER,
  OWNER,
  PRINCIPAL,
  plugin,
  rid,
  settle,
  welcome,
} from './memory-bus.ts';
export { type TestIdentity, testIdentity } from './identity.ts';
export {
  TEST_PROCESS_UID,
  type TestProcess,
  type TestProcessTable,
  type TestProcessTableSpec,
  testProcessTable,
} from './processes.ts';
export {
  type OpenSocket,
  type RequestInit2 as TestRequestInit,
  type TestHost,
  type TestHostOptions,
  type TestResponse,
  testHost,
} from './host.ts';
export { inThreadDatabases } from './in-thread-db.ts';
export { testPluginClient } from './plugin-client.ts';
// File-browser and worktree tests must exercise the same pinners the host uses.
export { PosixSessionRootPinner, ProcfsSessionRootPinner } from '../host/adapters/pinned/index.ts';
export { FakeRetention, type RetentionRecord } from './retention.ts';
export { testExists, testReadBytes, testReadText } from './read-text.ts';
export {
  COMPARED,
  type DescriptorRow,
  type FieldDiff,
  type Table,
  fieldDiffs,
  rowsOf,
} from './parity.ts';
export { RouteTable, compareRouteSpecificity, orderRoutesBySpecificity } from './router.ts';
export { MemoryStateFolder, SimulatedCrash, parseDocument } from './state.ts';
export { type ToolCase, toolConformance } from './tool-suite.ts';
export {
  type DiskRoot,
  type DiskSessionsRoots,
  diskPaths,
  diskFolders,
  diskRoot,
  diskScratchRoot,
  diskSessionsRoot,
  diskSessionsRoots,
} from './disk-root.ts';
export {
  type FakeChannel,
  type FakeHelperChannel,
  fakeHelperChannel,
  realHelperChannel,
  realScratch,
} from './helper-channel.ts';
