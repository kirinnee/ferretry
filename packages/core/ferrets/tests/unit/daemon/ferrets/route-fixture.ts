import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';

import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { ApiRequest, CallStanding } from '@ferretry/kernel/contract';
import { definePlugin } from '@ferretry/kernel/manifest';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  CONVERSATION_STAGE_KEY,
  ConversationStage,
  type ConversationStageSource,
  FerretFiles,
  FerretsPort,
  type FerretId,
  type FerretRecord,
  Harnesses,
  LAUNCH_ROOTS_KEY,
  LaunchRoots,
  type LaunchRootsSource,
  Logins,
  OPENING_ATTACHMENTS_KEY,
  OpeningAttachments,
  type OpeningAttachmentsSource,
  type RuntimeStartSource,
  Runners,
  StartDecide,
  type StartDecideInput,
} from '../../../../contract/index.ts';
import { type FakeHarness, type FakeRunner, ferretId, T0 } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';

/** Who calls: the `x-test-caller` header names a ferret (`ferret:<id>`), else the owner at the machine. */
const callerHeader = 'x-test-caller';
const standingFor = (request: ApiRequest): CallStanding => {
  const raw = request.headers.get(callerHeader);
  return raw?.startsWith('ferret:') === true ? ferretStanding(raw.slice(7) as FerretId) : ownerStanding();
};
export const as = (ferret: string) => ({ headers: { [callerHeader]: `ferret:${ferret}` } });

/** The harness reports that the ferret's turn is over, and what it said about itself in that turn is carried out. */
export async function turnEnds(h: TestHost, ferret: string): Promise<void> {
  const told = await h.request('POST', '/v1/ferrets/hook-event', { body: { kind: 'turn-done' }, ...as(ferret) });
  if (told.status !== 202) throw new Error(`the turn's end was refused: ${String(told.status)}`);
  for (let turn = 0; turn < 40; turn += 1) {
    await h.settle();
    const now = (await h.request('GET', `/v1/ferrets/${ferret}`)).json<{ state: string; finishedAt?: string }>();
    if (now.finishedAt !== undefined) return;
    await h.clock.advance(100);
  }
  throw new Error('its turn is over and it still runs');
}

export const record = (id: string, parent?: string, folder = `/work/${id}`): FerretRecord => ({
  format: 1,
  id: ferretId(id),
  name: id,
  ...(parent === undefined ? {} : { parent: ferretId(parent) }),
  role: parent === undefined ? 'lead' : 'helper',
  harness: 'claude-code',
  runner: 'tmux',
  folder,
  state: 'working',
  createdAt: T0,
  stateAt: T0,
});

/** The two plugins on the security path that take Ferrets' provide hooks, as fakes with their real ids. */
const harnessPlugin = (harness: FakeHarness) =>
  implementDaemon(
    definePlugin({
      // The plugin's id IS its harness key (`claude-code`, `codex`): the only two takers `harnesses` names.
      id: harness.key,
      title: `${harness.key} (fake)`,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Harnesses, key: harness.key }] },
    }),
    // Each plugin id takes only its own key; the type names both, so the one it does not take is absent by construction.
    { build: () => ({ hooks: { [`harnesses:${harness.key}`]: harness } as never }) },
  );
const runnerPlugin = (runner: FakeRunner) =>
  implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Terminals (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );

/**
 * A stand-in for the owner of attachments on `opening.attachments` (a security-path provide hook): a plugin with an id
 * `id` (Conversation's real id by default, the only taker the hook names) that provides `source` under the hook's one key.
 */
export const fakeAttachmentsOwner = (source: OpeningAttachmentsSource, id = 'conversation') =>
  implementDaemon(
    definePlugin({
      id,
      title: 'Attachments owner (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: OpeningAttachments, key: OPENING_ATTACHMENTS_KEY }] },
    }),
    { build: () => ({ hooks: { 'opening.attachments:opening': source } }) },
  );

/** A stand-in for Conversation on `conversation.stage` (a security-path provide hook): the one provider, under its one key. */
export const fakeStageOwner = (source: ConversationStageSource, id = 'conversation') =>
  implementDaemon(
    definePlugin({
      id,
      title: 'Conversation index (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: ConversationStage, key: CONVERSATION_STAGE_KEY }] },
    }),
    { build: () => ({ hooks: { 'conversation.stage:conversation': source } }) },
  );

/**
 * A stand-in consumer of the Ferrets port with a real plugin id (`warden`, `packs`, `lessons`…): the kernel binds the
 * port per consumer, so a test that acts as that plugin takes it with `host.provided(FerretsPort, id)`. It takes no hook.
 */
export const portConsumer = (id: string) =>
  implementDaemon(
    definePlugin({
      id,
      title: `${id} (fake consumer)`,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      needs: { ferrets: FerretsPort },
    }),
    { build: () => ({}) },
  );

/**
 * A stand-in for Packs: a plugin with Packs' real id that takes `start.decide` and answers `answer` (anything, garbage
 * included), recording what it was asked. It also needs the Ferrets port, so a test takes the port as Packs with
 * `host.provided(FerretsPort, 'packs')`. Its own yes on `start.decide` is what admits a child (RULING #43).
 */
export const fakePacks = (answer: (input: StartDecideInput) => unknown = () => ({ allow: true })) => {
  const asked: StartDecideInput[] = [];
  const plugin = implementDaemon(
    definePlugin({
      // Packs' manifest id, written out rather than read from the constant under test: a wrong answerer id goes red.
      id: 'packs',
      title: 'Packs (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      needs: { ferrets: FerretsPort },
      hooks: { takes: [{ hook: StartDecide }] },
    }),
    {
      build: () => ({
        hooks: {
          'start.decide': async (input: StartDecideInput) => {
            asked.push(input);
            return (await answer(input)) as never;
          },
        },
      }),
    },
  );
  return { asked, plugin };
};

export async function host(
  records: readonly FerretRecord[] = [],
  extra: {
    readonly harness?: FakeHarness;
    readonly runner?: FakeRunner;
    readonly config?: Readonly<Record<string, unknown>>;
    /** Who calls; `undefined` is a call with no credential. */
    readonly standing?: (request: ApiRequest) => CallStanding | undefined;
    /** What `RootHandle.pin` answers: the kernel's descriptor walk, or a stand-in for it. */
    readonly pinner?: Parameters<typeof testHost>[0]['pinner'];
    /** Answers the Git the file browser runs. */
    readonly spawn?: Parameters<typeof testHost>[0]['spawn'];
    /** The state home the kernel's fence guards (a path in the test world); default the test host's own. */
    readonly fenceHome?: string;
    /** Directories the kernel binds (the path asked → its real path), over `everyDirectory`. */
    readonly directories?: Readonly<Record<string, string>>;
    /** More plugins on the host (a fake taker of a Ferrets hook). */
    readonly plugins?: Parameters<typeof testHost>[0]['plugins'];
    /** What the kernel's state-home fence answers for a folder (the home's name, or none); it may throw. */
    readonly stateHomeHolding?: Parameters<typeof testHost>[0]['stateHomeHolding'];
    /** A real-disk state home the kernel's production fence judges (links, identity). */
    readonly stateHome?: string;
    /** The machine facts a boot-recovery composition test lends the real core. */
    readonly hostFacts?: Parameters<typeof testHost>[0]['hostFacts'];
    /** Text the stand-in redaction masks (same-width `*`). */
    readonly secrets?: readonly string[];
    /** A whole redaction in place of the stand-in (a test of what door a caller asks of the scope). */
    readonly redaction?: Parameters<typeof testHost>[0]['redaction'];
  } = {},
): Promise<TestHost> {
  const plugins = [
    ferrets,
    ...(extra.harness === undefined ? [] : [harnessPlugin(extra.harness)]),
    ...(extra.runner === undefined ? [] : [runnerPlugin(extra.runner)]),
    ...(extra.plugins ?? []),
  ];
  const first = await testHost({
    everyDirectory: true,
    plugins,
    gate: new StandInAdmission(extra.standing ?? standingFor),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
    ...(extra.config === undefined ? {} : { config: extra.config }),
    ...(extra.pinner === undefined ? {} : { pinner: extra.pinner }),
    ...(extra.spawn === undefined ? {} : { spawn: extra.spawn }),
    ...(extra.fenceHome === undefined ? {} : { fenceHome: extra.fenceHome }),
    ...(extra.directories === undefined ? {} : { directories: extra.directories }),
    ...(extra.stateHomeHolding === undefined ? {} : { stateHomeHolding: extra.stateHomeHolding }),
    ...(extra.stateHome === undefined ? {} : { stateHome: extra.stateHome }),
    ...(extra.hostFacts === undefined ? {} : { hostFacts: extra.hostFacts }),
    ...(extra.secrets === undefined ? {} : { secrets: extra.secrets }),
    ...(extra.redaction === undefined ? {} : { redaction: extra.redaction }),
  });
  if (records.length === 0) return first;
  for (const each of records) first.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  return await first.restart();
}

/** A stand-in for Projects (the one named taker of `launch.roots`): lists `source`'s roots as the known projects. */
export const fakeLaunchRoots = (source: LaunchRootsSource) =>
  implementDaemon(
    definePlugin({
      id: 'projects',
      title: 'Projects (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: LaunchRoots, key: LAUNCH_ROOTS_KEY }] },
    }),
    { build: () => ({ hooks: { 'launch.roots:projects': source } }) },
  );

/** What a fake Runtimes answers on `runtime.start`: any runtime resolves to Claude Code and the login `fake-login`. */
const FAKE_RUNTIME_LOGIN = 'fake-login';
export const fakeRuntimeStartAnswer: RuntimeStartSource = {
  login: async () => ({ ok: true }),
  resolve: async () => ({ ok: true, harness: 'claude-code', login: FAKE_RUNTIME_LOGIN }),
};

/**
 * A stand-in for Logins (the `logins` plugin, kind `anthropic`) that holds every login and needs nothing from it. A start
 * by runtime records the runtime's login, and the launch asks the Logins kind that holds it; with no Logins at all the
 * start is refused, so a fixture that starts by runtime holds this beside its fake Runtimes.
 */
export const fakeLogins = () =>
  implementDaemon(
    definePlugin({
      id: 'logins',
      title: 'Logins (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Logins, key: 'anthropic' }] },
    }),
    {
      build: () => ({
        hooks: {
          'logins:anthropic': {
            key: 'anthropic' as const,
            fields: [],
            harnesses: ['claude-code' as const],
            holds: () => true,
            signIn: async () => ({}) as never,
            status: async () => ({}) as never,
            env: async () => ({}),
          },
        },
      }),
    },
  );
