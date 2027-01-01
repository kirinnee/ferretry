/**
 * `@ferretry/core-ferrets/contract/testing` (§7.8): Ferrets' fakes and the conformance suites of its kinds. Terminals
 * runs its `runners:tmux` value through `runnerConformance` (including D15 `attach`); Claude Code and Codex run theirs
 * through `harnessConformance`; Logins through `loginKindConformance`. The fakes pass the same suites.
 */
import { describe, expect, test } from 'bun:test';
import { type ChildEnvironment, SECRET_REFERENCE_SOURCE } from '@ferretry/core-vault/contract';
import {
  ApiError,
  type FencedPath,
  type FerretId,
  type FolderRefusal,
  type WorkFolders,
} from '@ferretry/kernel/contract';
import { err, type Instant, instantFromEpochMs, ok, type Result } from '@ferretry/std';
import type { FerretCausesRead } from '../causes.ts';
import type { FerretHarness, FerretReading } from '../ports/harness.port.ts';
import type { LoginStartResolution, RuntimeStartResolution, RuntimeStartSource } from '../hooks.ts';
import { type CompactAt, CompactAtSchema } from '../view/compact-at.ts';
import {
  type FerretState,
  type FerretSummary,
  FerretSummarySchema,
  HARNESS_PLUGIN_IDS,
  type HarnessKey,
  type LoginKindKey,
  type PackId,
} from '../ids.ts';
import {
  type AttachRefusal,
  type ConversationImport,
  type DeliveryOutcome,
  HARNESS_STOP_KEYS,
  type HarnessFacts,
  type HarnessLaunchSettings,
  type HarnessStop,
  type HarnessTailRecord,
  type HarnessTranscriptBytes,
  HarnessTranscriptReplaced,
  type HarnessTranscriptStamp,
  type TranscriptFormatId,
  type HarnessTranscriptTail,
  type RunnerDelivery,
  type RunnerDeliveryFailure,
  type Delivery,
  type Harness,
  type TurnUsage,
  type UsageReader,
  type LaunchSpec,
  type LoginCredentialAnswer,
  type LoginKind,
  type OutboundMessage,
  type QueueOutcome,
  type Runner,
  type RunnerHandle,
  type RunnerPaneIdentity,
  runnerDeliveryFailure,
  type RunnerComposerCleared,
  type RunnerComposerSubmitted,
  type FormKey,
  type PickerKey,
  type RunnerFormCapture,
  type RunnerReplyPane,
  type TranscriptEntry,
  type RunnerHeldAt,
  type RunnerExit,
  type RunnerLook,
  type RunnerPaneObservation,
  type RunnerQueueOptions,
  type RunnerStop,
  type RunnerStopOutcome,
  type RunningFerret,
  type RunSpec,
  shouldPressStopKey,
  type StartRefusal,
  type Started,
} from '../kinds.ts';
import type {
  AutoResumeReport,
  FerretIngestEvidence,
  FerretLoginTimeline,
  FerretPaneLimit,
  FerretRuntimeRecord,
  FerretRuntimeRename,
  FerretPrompt,
  FerretAddress,
  FerretsApi,
  FerretWorkBranch,
  ManagedWorktreeSummary,
  ResumeOptions,
  Sitrep,
  StartFailure,
  StartRequest,
  StartReservation,
  StopOnly,
} from '../port.ts';
import { STOP_DECLINED, STOP_LAUNCH_MOVED } from '../port.ts';
import type { AgentJob, StoppedAgentJobs } from '../move.ts';
import { type AgentControl, DEFAULT_AGENT_CONTROL, NO_AGENT_CONTROL } from '../state.ts';

/** An archive as GitHub's release job packs one for a Mac: what a pinned program's own rows unpack. */
export { zipOf } from './zip-of.ts';

/** 2026-11-07T12:00:00Z. */
export const T0: Instant = instantFromEpochMs(1_794_052_800_000);
export const ferretId = (id: string): FerretId => id as FerretId;
export const fenced = (path: string): FencedPath => path as FencedPath;
/** An opaque child environment for runner and harness tests (names only; no value). */
export const emptyChildEnvironment = (): ChildEnvironment =>
  Object.freeze({ names: [] }) as unknown as ChildEnvironment;

// ─── runner ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A runner rejection carrying the contract's closed failure, as a real runner's errors carry it. */
export class FakeRunnerFailure extends Error {
  constructor(readonly deliveryFailure: RunnerDeliveryFailure) {
    super(`the fake runner: ${deliveryFailure.kind}`);
    this.name = 'FakeRunnerFailure';
  }
}

/** An in-memory runner: handles `%1`, `%2`, …; `attach` adopts a live handle without starting anything. */
export class FakeRunner implements Runner {
  readonly key = 'tmux' as const;
  starts = 0;
  /** Every delivery made, with the handle it went to. */
  readonly deliveries: { readonly handle: RunnerHandle; readonly delivery: RunnerDelivery }[] = [];
  /** Every message queued, with the handle it went to. */
  readonly queued: { readonly handle: RunnerHandle; readonly text: string }[] = [];
  /** What the next `queue` proves: `held` unless a test says otherwise. */
  queueOutcome: QueueOutcome = 'held';
  /** Every turn stop asked for, and every key one actually pressed (only ever a harness stop key). */
  readonly stops: { readonly handle: RunnerHandle; readonly stop: RunnerStop }[] = [];
  readonly pressed: { readonly handle: RunnerHandle; readonly key: string }[] = [];
  /** Whether the pane shows active work, as `stopTurn` reads it before deciding. */
  working = true;
  /** Set by a test: the closed failure the next `deliver` / `queue` / `stopTurn` rejects with, instead of writing. */
  fail: RunnerDeliveryFailure | undefined;
  readonly #live = new Map<string, RunningFerret & { readonly ferret: FerretId }>();
  #next = 0;

  /** TEST ONLY: a process that was already running before this daemon (the 5.0 switch, D15). */
  adoptable(ferret: FerretId): RunnerHandle {
    this.#next += 1;
    const handle = `%${this.#next}` as RunnerHandle;
    this.#live.set(handle, { handle, pid: 1000 + this.#next, startedAt: T0, ferret });
    return handle;
  }
  async start(spec: RunSpec): Promise<Result<RunningFerret, StartRefusal>> {
    this.starts += 1;
    this.#next += 1;
    const handle = `%${this.#next}` as RunnerHandle;
    const running = { handle, pid: 1000 + this.#next, startedAt: T0 };
    this.#live.set(handle, { ...running, ferret: spec.ferret });
    return ok(running);
  }
  async stop(handle: RunnerHandle, _how?: 'polite' | 'now', ferret?: FerretId): Promise<void> {
    // As the tmux runner does: a handle that names ANOTHER ferret's pane stops nothing.
    const live = this.#live.get(handle);
    if (ferret !== undefined && live !== undefined && live.ferret !== ferret) return;
    this.#live.delete(handle);
  }
  async resume(spec: RunSpec): Promise<Result<RunningFerret, StartRefusal>> {
    return await this.start(spec);
  }
  async attach(handle: RunnerHandle): Promise<Result<RunningFerret, AttachRefusal>> {
    const live = this.#live.get(handle);
    if (live === undefined) return err('gone');
    return ok({ handle: live.handle, ...(live.pid === undefined ? {} : { pid: live.pid }), startedAt: live.startedAt });
  }
  async alive(handle: RunnerHandle, ferret?: FerretId): Promise<boolean> {
    // A liveness probe a test makes on its own is not a production caller: listed, never refused.
    if (ferret === undefined) this.unnamed.push('alive');
    return this.#owns(handle, ferret);
  }
  /** What the next `identify` answers instead of the live pane: a test's own `'gone'`, or `undefined` for a runner that cannot tell. */
  identity: 'gone' | undefined | 'live' = 'live';
  async identify(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerPaneIdentity | 'gone' | undefined> {
    if (this.identity !== 'live') return this.identity;
    const live = this.#live.get(handle);
    if (live === undefined) return 'gone';
    // As the tmux runner does: another ferret's pane behind the handle is not this ferret's, so it is unknown.
    if (ferret !== undefined && live.ferret !== ferret) return undefined;
    return { handle, ...(live.pid === undefined ? {} : { pid: live.pid }), processStart: String(live.startedAt) };
  }
  /** TEST ONLY: set `false` for a runner that cannot tell whether a ferret's terminal is there ({@link paneOf} then proves nothing). */
  canTell = true;
  /** The live pane of a ferret, asked by the ferret (as the tmux runner asks by session name): its handle, or `'gone'`. */
  async paneOf(ferret: FerretId): Promise<RunnerHandle | 'gone' | undefined> {
    if (!this.canTell) return undefined;
    for (const [handle, live] of this.#live) if (live.ferret === ferret) return handle as RunnerHandle;
    return 'gone';
  }
  async signal(): Promise<void> {}
  async deliver(handle: RunnerHandle, delivery: RunnerDelivery, ferret?: FerretId): Promise<DeliveryOutcome> {
    this.#named('deliver', ferret);
    this.#fail();
    if (!this.#owns(handle, ferret)) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    await delivery.beforeWrite?.();
    this.deliveries.push({ handle, delivery });
    return delivery.text.startsWith('/') ? 'handled-local' : 'turn-started';
  }
  async queue(
    handle: RunnerHandle,
    text: string,
    ferret?: FerretId,
    options?: RunnerQueueOptions,
  ): Promise<QueueOutcome> {
    this.#named('queue', ferret);
    this.#fail();
    if (!this.#owns(handle, ferret)) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    await options?.beforeWrite?.();
    this.queued.push({ handle, text });
    return this.queueOutcome;
  }
  async stopTurn(handle: RunnerHandle, stop: RunnerStop, ferret?: FerretId): Promise<RunnerStopOutcome> {
    this.#named('stopTurn', ferret);
    this.#fail();
    if (!this.#owns(handle, ferret)) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    this.stops.push({ handle, stop });
    if (!shouldPressStopKey(this.working, stop)) return { pressed: false, working: this.working };
    this.pressed.push({ handle, key: stop.key });
    return { pressed: true, working: false };
  }
  /**
   * The send path's pane look and composer acts (additive). A test sets what the pane shows (`pane`, `held`), and sees
   * every composer message cleared or submitted and every stop-and-wait. A handle with nothing live behind it observes
   * nothing, and a write to it rejects `not_ready`/`exited`, as `deliver` does.
   */
  pane: RunnerPaneObservation = { alive: true, dead: false, promptReady: true, activeWork: false };
  /** What `heldAt` answers; `'throw'` is a pane that cannot be read. */
  held: RunnerHeldAt | undefined | 'throw' = undefined;
  /** What the next `clearComposer` / `submitComposer` answers. */
  clearOutcome: RunnerComposerCleared = 'cleared';
  submitOutcome: RunnerComposerSubmitted = 'submitted';
  readonly cleared: { readonly handle: RunnerHandle; readonly text: string }[] = [];
  readonly submitted: { readonly handle: RunnerHandle; readonly text: string; readonly strict: boolean }[] = [];
  readonly stoppedActive: { readonly handle: RunnerHandle; readonly stop: RunnerStop }[] = [];
  async observe(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerPaneObservation | undefined> {
    this.#named('observe', ferret);
    return this.#owns(handle, ferret) ? this.pane : undefined;
  }
  async heldAt(handle: RunnerHandle, text: string, ferret?: FerretId): Promise<RunnerHeldAt | undefined> {
    this.#named('heldAt', ferret);
    void text;
    if (!this.#owns(handle, ferret) || this.held === 'throw')
      throw new Error('the fake runner could not read the pane');
    return this.held;
  }
  /** The sends this runner held and let go unsent, for `neverSent`. */
  readonly unsent = new Set<string>();
  async neverSent(_ferret: FerretId, sendId: string): Promise<boolean> {
    return this.unsent.has(sendId);
  }
  async clearComposer(handle: RunnerHandle, text: string, ferret?: FerretId): Promise<RunnerComposerCleared> {
    this.#named('clearComposer', ferret);
    this.#fail();
    if (!this.#owns(handle, ferret)) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    this.cleared.push({ handle, text });
    return this.clearOutcome;
  }
  async submitComposer(
    handle: RunnerHandle,
    text: string,
    strict = false,
    ferret?: FerretId,
  ): Promise<RunnerComposerSubmitted> {
    this.#named('submitComposer', ferret);
    this.#fail();
    if (!this.#owns(handle, ferret)) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    this.submitted.push({ handle, text, strict });
    return this.submitOutcome;
  }
  async stopActiveTurn(
    handle: RunnerHandle,
    stop: RunnerStop,
    ferret?: FerretId,
  ): Promise<RunnerPaneObservation | undefined> {
    this.#named('stopActiveTurn', ferret);
    this.#fail();
    if (!this.#owns(handle, ferret)) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    this.stoppedActive.push({ handle, stop });
    if (shouldPressStopKey(this.working, stop)) this.pressed.push({ handle, key: stop.key });
    return this.pane;
  }
  /**
   * The structured-question form seam (additive). A test sets what the pane shows (`form`, `undefined` is a pane that
   * cannot be read) and sees every key pressed and text pasted, in order. A handle with nothing live behind it captures
   * nothing, and a write to it rejects `not_ready`/`exited`, as `deliver` does.
   */
  form: RunnerFormCapture | undefined = {
    alive: true,
    dead: false,
    promptReady: false,
    activeWork: false,
    visible: '',
    history: '',
  };
  /** What `replyPane` answers for a pane this fake owns (reply streaming): a test sets `screen` to the drawing it wants parsed. */
  replyScreen: RunnerReplyPane | undefined = { alive: true, dead: false, activeWork: false, columns: 100, screen: '' };
  async replyPane(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerReplyPane | undefined> {
    this.#named('replyPane', ferret);
    return this.#owns(handle, ferret) ? this.replyScreen : undefined;
  }
  readonly formKeys: { readonly handle: RunnerHandle; readonly key: FormKey }[] = [];
  readonly formPastes: { readonly handle: RunnerHandle; readonly text: string }[] = [];
  /** Runs after each key or paste lands, so a test can redraw `form` the way a real form would. */
  onFormWrite: (write: { readonly key?: FormKey; readonly text?: string }) => void = () => {};
  async formCapture(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerFormCapture | undefined> {
    this.#named('formCapture', ferret);
    return this.#owns(handle, ferret) ? this.form : undefined;
  }
  async formKey(
    handle: RunnerHandle,
    key: FormKey,
    ferret?: FerretId,
    options?: Pick<RunnerStop, 'refuseOverPrompt'> & { readonly last?: () => boolean },
  ): Promise<void> {
    this.#named('formKey', ferret);
    this.#fail();
    if (!this.#owns(handle, ferret)) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    // This fake has no live screen to prove safe for an unattended stop.
    if (options?.refuseOverPrompt === true) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'dialog' });
    // The caller's synchronous last look, right before the key lands.
    if (options?.last?.() === false) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'busy' });
    this.formKeys.push({ handle, key });
    this.onFormWrite({ key });
  }
  readonly pickerKeys: { readonly handle: RunnerHandle; readonly key: PickerKey }[] = [];
  async pickerKey(handle: RunnerHandle, key: PickerKey, ferret?: FerretId): Promise<void> {
    this.#named('pickerKey', ferret);
    this.#fail();
    if (!this.#owns(handle, ferret)) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    this.pickerKeys.push({ handle, key });
  }
  readonly modelSwitchAnswers: { readonly handle: RunnerHandle; readonly requested: string }[] = [];
  /** What `answerModelSwitch` answers (a test sets it). */
  modelSwitchOutcome: 'answered' | 'absent' | 'awaiting' = 'absent';
  async answerModelSwitch(
    handle: RunnerHandle,
    requested: string,
    ferret?: FerretId,
  ): Promise<'answered' | 'absent' | 'awaiting'> {
    this.#named('answerModelSwitch', ferret);
    this.#fail();
    if (!this.#owns(handle, ferret)) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    this.modelSwitchAnswers.push({ handle, requested });
    return this.modelSwitchOutcome;
  }
  async formPaste(handle: RunnerHandle, text: string, ferret?: FerretId): Promise<void> {
    this.#named('formPaste', ferret);
    this.#fail();
    if (!this.#owns(handle, ferret)) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    this.formPastes.push({ handle, text });
    this.onFormWrite({ text });
  }
  /**
   * What `look` sees on each live handle's pane, set by a test (`frame` is the screen's identity); a live handle
   * with none set shows an idle prompt on frame `idle`. A handle with nothing live behind it shows nothing.
   */
  readonly screens = new Map<RunnerHandle, RunnerLook>();
  /** Every handle `look` was asked about, in order. */
  readonly looked: RunnerHandle[] = [];
  async look(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerLook | undefined> {
    this.#named('look', ferret);
    this.looked.push(handle);
    if (!this.#owns(handle, ferret) || this.deadPanes.has(handle)) return undefined;
    return this.screens.get(handle) ?? { frame: 'idle', working: false, atPrompt: true, permission: false };
  }
  /**
   * What `gone` answers for a ferret with nothing live: `true` (proven gone), `false` (nothing proven), or a throw, set by
   * a test. A ferret with a live pane is never gone.
   */
  goneAnswer: boolean | 'throw' = true;
  /** Every ferret `gone` was asked about, in order. */
  readonly goneAsked: FerretId[] = [];
  async gone(ferret: FerretId): Promise<boolean> {
    this.goneAsked.push(ferret);
    if ([...this.#live.values()].some(live => live.ferret === ferret)) return false;
    if (this.goneAnswer === 'throw') throw new Error('the fake runner could not ask');
    return this.goneAnswer;
  }
  /**
   * When set, a call that names no ferret THROWS, and every such call is listed in {@link FakeRunner.unnamed} either way:
   * a pane id is not an identity, so a production caller that reaches a handle without the ferret it is for is the bug
   * (a stale handle then reaches ANOTHER ferret's pane). The ferrets unit fixture sets it.
   */
  requireFerret = false;
  readonly unnamed: string[] = [];
  #named(method: string, ferret: FerretId | undefined): void {
    if (ferret !== undefined) return;
    this.unnamed.push(method);
    if (this.requireFerret) throw new Error(`FakeRunner.${method} was called with a handle and no ferret`);
  }
  /**
   * TEST ONLY: every live pane of `from` now belongs to `to`, and the handles stay as they were: a tmux server that
   * restarted hands the same pane ids out again, so a record that kept `from`'s handle now names `to`'s pane.
   */
  reassign(from: FerretId, to: FerretId): void {
    for (const [handle, live] of this.#live) if (live.ferret === from) this.#live.set(handle, { ...live, ferret: to });
  }
  /** The pane behind `handle` is live and, when the call is FOR a ferret, that ferret's own (as the tmux runner proves it). */
  #owns(handle: RunnerHandle, ferret: FerretId | undefined): boolean {
    const live = this.#live.get(handle);
    return live !== undefined && (ferret === undefined || live.ferret === ferret);
  }
  /** TEST ONLY: how a pane whose program ended is answered by `exited`, per handle; absent = the pane is live (or not there). */
  readonly deadPanes = new Map<RunnerHandle, RunnerExit>();
  /** Every `[ferret, handle]` `exited` was asked about, in order. */
  readonly exitedAsked: (readonly [FerretId, RunnerHandle])[] = [];
  /** What the next `exited` does instead of answering: a test's own throw. */
  exitedAnswer: 'answer' | 'throw' = 'answer';
  async exited(ferret: FerretId, handle: RunnerHandle): Promise<RunnerExit | undefined> {
    this.exitedAsked.push([ferret, handle]);
    if (this.exitedAnswer === 'throw') throw new Error('the fake runner could not ask');
    return this.#live.get(handle)?.ferret === ferret ? this.deadPanes.get(handle) : undefined;
  }
  /** TEST ONLY: what a dead pane still shows, per handle (what `deadScreen` answers). */
  readonly deadScreens = new Map<RunnerHandle, string>();
  async deadScreen(ferret: FerretId, handle: RunnerHandle): Promise<string | undefined> {
    return this.#live.get(handle)?.ferret === ferret && this.deadPanes.has(handle)
      ? this.deadScreens.get(handle)
      : undefined;
  }
  /** TEST ONLY: the program in the pane behind `handle` ended and tmux kept the pane (`screen` is what it still shows). */
  die(handle: RunnerHandle, how: RunnerExit = {}, screen?: string): void {
    this.deadPanes.set(handle, how);
    if (screen !== undefined) this.deadScreens.set(handle, screen);
  }
  /** TEST ONLY: the host went down and took the runner's server with it: every pane is gone. */
  reboot(): void {
    this.#live.clear();
  }
  #fail(): void {
    const failure = this.fail;
    this.fail = undefined;
    if (failure !== undefined) throw new FakeRunnerFailure(failure);
  }
}

export interface RunnerSubject {
  readonly runner: Runner;
  readonly spec: RunSpec;
  /** A live process started outside this runner instance (a previous daemon), returned by handle. */
  adoptable(): Promise<RunnerHandle>;
  /** How many processes this runner has started (attach must not add one). */
  starts(): number;
  /**
   * Required of a runner that offers `stopTurn`: lets the suite set whether the pane behind a handle shows active work,
   * and see every key that actually reached it, so "only under the rule" is checked against the pane, not the answer.
   */
  readonly stopPane?: {
    working(handle: RunnerHandle, working: boolean): void | Promise<void>;
    keys(handle: RunnerHandle): readonly string[] | Promise<readonly string[]>;
  };
}

/** The `runners` conformance suite, with spine D15: `attach` adopts a live handle WITHOUT restarting it. */
export function runnerConformance(name: string, make: () => RunnerSubject | Promise<RunnerSubject>): void {
  describe(`runner conformance: ${name}`, () => {
    test('a started ferret is alive until stopped', async () => {
      const subject = await make();
      const started = await subject.runner.start(subject.spec);
      if (!started.ok) throw new Error('start refused');
      expect(await subject.runner.alive(started.value.handle)).toBe(true);
      await subject.runner.stop(started.value.handle, 'now');
      expect(await subject.runner.alive(started.value.handle)).toBe(false);
    });
    test('attach adopts a live handle without starting anything (D15)', async () => {
      const subject = await make();
      const handle = await subject.adoptable();
      const before = subject.starts();
      const attached = await subject.runner.attach(handle);
      expect(attached.ok).toBe(true);
      if (attached.ok) expect(attached.value.handle).toBe(handle);
      expect(subject.starts()).toBe(before);
      expect(await subject.runner.alive(handle)).toBe(true);
    });
    test('attach to a handle with nothing behind it is refused, never a start (D15)', async () => {
      const subject = await make();
      const before = subject.starts();
      const attached = await subject.runner.attach('%99999' as RunnerHandle);
      expect(attached.ok).toBe(false);
      expect(subject.starts()).toBe(before);
    });
    test('a delivery to a live ferret lands after its beforeWrite step and answers an outcome', async () => {
      const subject = await make();
      const started = await subject.runner.start(subject.spec);
      if (!started.ok) throw new Error('start refused');
      const steps: string[] = [];
      const outcome = await subject.runner.deliver(started.value.handle, {
        text: 'hello',
        beforeWrite: async () => {
          steps.push('before');
        },
      });
      expect(['turn-started', 'handled-local']).toContain(outcome);
      expect(steps).toEqual(['before']);
      await subject.runner.stop(started.value.handle, 'now');
    });
    test('a delivery to a handle with nothing behind it rejects and starts nothing', async () => {
      const subject = await make();
      const before = subject.starts();
      await expect(subject.runner.deliver('%99999' as RunnerHandle, { text: 'hello' })).rejects.toThrow();
      expect(subject.starts()).toBe(before);
    });
    test('harness-refusals: a handle with nothing behind it is answered as nothing typed, never as typed-unconfirmed', async () => {
      const subject = await make();
      const failure = await subject.runner.deliver('%99999' as RunnerHandle, { text: 'hello' }).then(
        () => undefined,
        (error: unknown) => runnerDeliveryFailure(error),
      );
      // A runner may leave the rejection unclassified; one that classifies it must say nothing was typed.
      if (failure !== undefined) expect(failure.kind).not.toBe('unconfirmed');
    });
    test('harness-refusals shouldPressStopKey: a turn stop presses only a harness stop key, and only under the rule', async () => {
      const subject = await make();
      const stopTurn = subject.runner.stopTurn?.bind(subject.runner);
      if (stopTurn === undefined) return;
      const pane = subject.stopPane;
      if (pane === undefined) throw new Error('a runner with stopTurn must give the suite stopPane to check the rule');
      const started = await subject.runner.start(subject.spec);
      if (!started.ok) throw new Error('start refused');
      const handle = started.value.handle;
      // Idle, with a key that is not harmless there (Codex quits on it): never pressed, and the pane got no key.
      await pane.working(handle, false);
      expect(await stopTurn(handle, { key: 'Escape', whenIdle: false })).toMatchObject({ pressed: false });
      expect(await pane.keys(handle)).toEqual([]);
      // Idle, with a key harmless there: pressed once.
      expect(await stopTurn(handle, { key: 'Escape', whenIdle: true })).toMatchObject({ pressed: true });
      expect(await pane.keys(handle)).toEqual(['Escape']);
      // Working: pressed once even when the key is not harmless at an idle prompt.
      await pane.working(handle, true);
      expect(await stopTurn(handle, { key: 'Escape', whenIdle: false })).toMatchObject({ pressed: true });
      const keys = await pane.keys(handle);
      expect(keys).toEqual(['Escape', 'Escape']);
      for (const key of keys) expect(HARNESS_STOP_KEYS).toContain(key as (typeof HARNESS_STOP_KEYS)[number]);
      await subject.runner.stop(handle, 'now');
    });
    test('harness-refusals: a turn stop at a handle with nothing behind it is not_ready/exited and starts nothing', async () => {
      const subject = await make();
      const stopTurn = subject.runner.stopTurn?.bind(subject.runner);
      if (stopTurn === undefined) return;
      const before = subject.starts();
      const gone = await stopTurn('%99999' as RunnerHandle, { key: 'Escape', whenIdle: true }).then(
        () => 'resolved' as const,
        (error: unknown) => runnerDeliveryFailure(error),
      );
      expect(gone).toEqual({ kind: 'not_ready', why: 'exited' });
      expect(subject.starts()).toBe(before);
    });
    test('a queue into a live ferret answers held, typed or left; to a handle with nothing behind it, rejects', async () => {
      const subject = await make();
      // Optional on the kind: a runner that cannot queue has nothing to prove here.
      if (subject.runner.queue === undefined) return;
      const started = await subject.runner.start(subject.spec);
      if (!started.ok) throw new Error('start refused');
      expect(['held', 'typed', 'left']).toContain(await subject.runner.queue(started.value.handle, 'hello'));
      const before = subject.starts();
      await expect(subject.runner.queue('%99999' as RunnerHandle, 'hello')).rejects.toThrow();
      expect(subject.starts()).toBe(before);
      await subject.runner.stop(started.value.handle, 'now');
    });
    test('attach after stop is refused', async () => {
      const subject = await make();
      const handle = await subject.adoptable();
      await subject.runner.stop(handle, 'now');
      expect((await subject.runner.attach(handle)).ok).toBe(false);
    });
  });
}

// ─── harness ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the fake harnesses say about themselves: shaped like a real harness's, naming no real harness's file. */
export const FAKE_HARNESS_FACTS: HarnessFacts = {
  displayName: 'Fake harness',
  instructionFile: 'INSTRUCTIONS.md',
  skillsDir: 'skills',
  mcp: { format: 'json', file: 'mcp.json' },
  transcriptFormat: 'claude',
  catalogHalf: 'claude',
};

/**
 * The key of the fake THIRD harness: a harness the contract has never heard of (neither `claude-code` nor `codex`).
 * It exists to prove the harness seam is open: a plugin that declares this key boots, starts, delivers and reads a
 * transcript with no edit to Ferrets, the way a real third harness will.
 */
export const THIRD_HARNESS_KEY: HarnessKey = 'fake-third';

/** What the fake third harness says about itself: every fact differs from both real harnesses'. */
export const THIRD_HARNESS_FACTS: HarnessFacts = {
  displayName: 'Fake Third',
  instructionFile: 'THIRD.md',
  skillsDir: 'skills',
  mcp: { format: 'toml', file: 'third-mcp.toml' },
  transcriptFormat: 'fake-jsonl',
  catalogHalf: 'fake-third',
};

/** The fake third harness over its own `agent-homes` folder ({@link THIRD_HARNESS_KEY}). */
export const fakeThirdHarness = (homes = '/home/third-agent-homes'): FakeHarness =>
  new FakeHarness(THIRD_HARNESS_KEY, homes, THIRD_HARNESS_FACTS);

/**
 * A harness that names one home per ferret under its own `homes` folder (a fixture path, never a real one), writes
 * one file there, starts through the runner it is given and delivers idempotently.
 */
export class FakeHarness implements Harness {
  readonly accepts: readonly LoginKindKey[] = ['anthropic', 'api-key'];
  readonly delivered: OutboundMessage[] = [];
  /** Every launch spec this harness was handed (start and resume), so a test sees what reached it. */
  readonly launched: LaunchSpec[] = [];
  /** The harness conversation of every RESUME (a launch that names one), in order: a fresh start adds nothing. */
  readonly resumed: string[] = [];
  /** Every launch spec `prepareHome` was handed, in order. */
  readonly prepared: LaunchSpec[] = [];
  readonly #seen = new Set<string>();
  /** The harness's own hand-over (`Harness.inject`); absent, as for Claude Code, until a test sets one. */
  inject: Harness['inject'];
  /** Whether the conversation a resume names is in the ferret's home (`Harness.hasConversation`); absent until a test sets one. */
  declare hasConversation: Harness['hasConversation'];
  /** The harness's own refusal of the resume a move makes (`Harness.resumeRefusal`); absent until a test sets one. */
  declare resumeRefusal: Harness['resumeRefusal'];
  /** The conversation this fake PROVES its last launch wrote (`Harness.provedConversation`); absent until a test sets one. */
  declare provedConversation: Harness['provedConversation'];
  /** The proof that the conversation a running ferret says it is in is its own (`Harness.followedConversation`); absent until a test sets one. */
  declare followedConversation: Harness['followedConversation'];
  /** What makes the harness read that conversation from now on (`Harness.followConversation`); absent until a test sets one. */
  declare followConversation: Harness['followConversation'];
  /** The conversations this fake's shared history pool holds: empty until one is staged (`importConversation`). */
  readonly pool = new Set<string>();
  /** The conversations its own launches named (a fresh start's `conv-<ferret>`), which its homes then hold. */
  readonly #own = new Set<string>();
  /** Every copy-on-link this fake was asked for, in order. */
  readonly imported: ConversationImport[] = [];
  /** Copy-on-link: the transcript lands in the pool (a name already there stays: the answer is still ok). */
  async importConversation(input: ConversationImport): Promise<Result<void, { readonly reason: string }>> {
    this.imported.push(input);
    this.pool.add(input.id);
    return ok(undefined);
  }
  /** The copy just staged taken back out of the pool (`Harness.takeBackImport`). */
  async takeBackImport(conversation: string): Promise<void> {
    this.pool.delete(conversation);
  }
  /**
   * Makes `hasConversation` HONEST, as a real harness's is: `true` only for a conversation staged in the pool or written by
   * its own launches, `false` (proved absent) for any other. Without it the fake leaves `hasConversation` unset and every
   * resume is attempted as asked, which hides a conversation that was never staged.
   */
  honestHistory(): this {
    this.hasConversation = async (_spec, id) => this.pool.has(id) || this.#own.has(id);
    return this;
  }
  /** The harness's turn stop; a test sets it to `undefined` for a harness that names none. */
  turnStop: HarnessStop | undefined = { key: 'Escape', safeWhenIdle: true };
  /** The transcript this fake proves for a ferret (U5): a test sets one to prove it; a ferret with none has no transcript. */
  readonly transcripts = new Map<FerretId, { stamp: HarnessTranscriptStamp; records: readonly HarnessTailRecord[] }>();
  /**
   * The raw transcript bytes this fake proves for a ferret (G162): a test sets one to prove it. Setting another array
   * REPLACES the file, so a handle opened on the old one rejects `HarnessTranscriptReplaced`. Set `format` for codex.
   */
  readonly bytes = new Map<FerretId, Uint8Array>();
  /** Which parser speaks the fake's bytes (starts as the facts' `transcriptFormat`). */
  bytesFormat: TranscriptFormatId;
  /** Every ferret a `transcriptBytes` ask OPENED a handle for, in order (an ask that proves no transcript opens none, so it is not counted: it leaves nothing to close). */
  readonly bytesAsked: FerretId[] = [];
  /** Every ferret whose handle was closed, in order (a handle's `close()` is idempotent in the real harnesses, not here). */
  readonly bytesClosed: FerretId[] = [];
  readonly #bytesTokens = new WeakMap<Uint8Array, string>();
  /** How many times each half of the transcript was asked for, so a test sees what a sample cost. */
  readonly stamped: FerretId[] = [];
  readonly tailed: FerretId[] = [];
  /**
   * What `launchSettings` answers for a ferret (W2-c): a test sets one, or an `Error` to make the harness throw. A ferret
   * with none is `unknown`. Set `launchSettings` itself to `undefined` for a harness that offers no comparison.
   */
  readonly launchAnswers = new Map<FerretId, HarnessLaunchSettings | Error>();
  /** Every ferret `launchSettings` was asked about, in order. */
  readonly launchAsked: FerretId[] = [];
  launchSettings: Harness['launchSettings'] = async (ferret: FerretId): Promise<HarnessLaunchSettings> => {
    this.launchAsked.push(ferret);
    const answer = this.launchAnswers.get(ferret);
    if (answer instanceof Error) throw answer;
    return answer ?? { kind: 'unknown' };
  };
  async transcriptStamp(ferret: FerretId): Promise<HarnessTranscriptStamp | undefined> {
    this.stamped.push(ferret);
    return this.transcripts.get(ferret)?.stamp;
  }
  async transcriptBytes(ferret: FerretId): Promise<HarnessTranscriptBytes | undefined> {
    const opened = this.bytes.get(ferret);
    if (opened === undefined) return undefined;
    this.bytesAsked.push(ferret);
    let file = this.#bytesTokens.get(opened);
    if (file === undefined) {
      file = crypto.randomUUID().replaceAll('-', '').slice(0, 22);
      this.#bytesTokens.set(opened, file);
    }
    const still = (): boolean => this.bytes.get(ferret) === opened;
    return {
      format: this.bytesFormat,
      file,
      size: opened.length,
      mtimeMs: 1,
      read: async (offset, length) => {
        if (!still()) throw new HarnessTranscriptReplaced();
        return opened.slice(offset, offset + length);
      },
      stat: async () => (still() ? { size: opened.length, mtimeMs: 1 } : undefined),
      close: async () => {
        this.bytesClosed.push(ferret);
      },
    };
  }
  async transcriptTail(ferret: FerretId, limit: number): Promise<HarnessTranscriptTail> {
    this.tailed.push(ferret);
    const found = this.transcripts.get(ferret);
    return found === undefined ? { kind: 'unresolved' } : { kind: 'read', records: found.records.slice(-limit) };
  }
  constructor(
    readonly key: HarnessKey = 'claude-code',
    /** This harness's own `agent-homes` folder: `homeFor` answers `<homes>/<ferret>`. */
    readonly homes: string = '/home/agent-homes',
    /** What it says about itself (`Harness.facts`); the default speaks the Claude transcript format. */
    readonly facts: HarnessFacts = FAKE_HARNESS_FACTS,
  ) {
    this.bytesFormat = facts.transcriptFormat;
  }

  async discover() {
    return { found: true as const, binary: '/usr/bin/fake-harness', version: '1.0.0' };
  }
  async homeFor(ferret: FerretId): Promise<FencedPath> {
    if (ferret === '' || ferret.includes('/') || ferret === '.' || ferret === '..')
      throw new Error('the ferret id must be one plain name');
    return fenced(`${this.homes}/${ferret}`);
  }
  async prepareHome(spec: LaunchSpec) {
    if (spec.home !== (await this.homeFor(spec.ferret)))
      throw new Error('the launch home is not this harness’s home for the ferret');
    this.prepared.push(spec);
    return { files: [fenced(`${spec.home}/INSTRUCTIONS.md`)], args: [] };
  }
  async start(spec: LaunchSpec, runner: Runner, env: ChildEnvironment): Promise<Result<Started, StartRefusal>> {
    this.launched.push(spec);
    const running = await runner.start({ ferret: spec.ferret, command: ['fake-harness'], cwd: spec.folder, env });
    if (running.ok) this.#own.add(`conv-${spec.ferret}`);
    return running.ok ? ok({ running: running.value, harnessConversation: `conv-${spec.ferret}` }) : running;
  }
  async resume(spec: LaunchSpec, runner: Runner, env: ChildEnvironment, conversation: string) {
    this.launched.push(spec);
    this.resumed.push(conversation);
    const running = await runner.resume(
      { ferret: spec.ferret, command: ['fake-harness', '--resume'], cwd: spec.folder, env },
      conversation,
    );
    return running.ok ? ok({ running: running.value, harnessConversation: conversation }) : running;
  }
  async stop(ferret: FerretId, handle: RunnerHandle, runner: Runner, how: 'polite' | 'now') {
    await runner.stop(handle, how, ferret);
  }
  async deliver(_ferret: FerretId, _handle: RunnerHandle, message: OutboundMessage): Promise<Delivery> {
    if (!this.#seen.has(message.id)) {
      this.#seen.add(message.id);
      this.delivered.push(message);
    }
    return { status: 'delivered', id: message.id };
  }
  /** What `transcript.read` answers (a test sets the conversation's entries; empty by default). */
  entries: readonly TranscriptEntry[] = [];
  readonly transcript = {
    read: async (): Promise<readonly TranscriptEntry[]> => this.entries,
    follow: async function* () {},
    find: async () => undefined,
  };
  readonly usage: UsageReader = { turns: async () => [] };
  readonly conversations = { list: async () => [] };
}

export interface HarnessSubject {
  readonly harness: Harness;
  readonly runner: Runner;
  readonly spec: LaunchSpec;
  /** How many times a message with this id reached the ferret. */
  deliveredCount(id: string): number;
  /**
   * Set for a harness that refuses every `deliver` because another subsystem owns its send path (Codex: Conversation).
   * The delivery case then holds it to refusing both attempts and reaching the ferret zero times.
   */
  readonly deliversElsewhere?: true;
}

export const sampleLaunchSpec = (harness: HarnessKey = 'claude-code'): LaunchSpec => ({
  ferret: ferretId('f1'),
  name: 'Fern',
  role: 'lead',
  harness,
  folder: fenced('/work/project'),
  home: fenced('/home/agent-homes/f1'),
  instructions: [],
  parts: [],
});

/** The `harnesses` conformance suite (§4.3): start/stop through the runner, idempotent delivery, home-only writes. */
export function harnessConformance(name: string, make: () => HarnessSubject | Promise<HarnessSubject>): void {
  describe(`harness conformance: ${name}`, () => {
    test('discover answers found or missing without starting anything', async () => {
      const { harness } = await make();
      const found = await harness.discover();
      expect(typeof found.found).toBe('boolean');
    });
    test('prepareHome writes only inside the ferret’s home', async () => {
      const { harness, spec } = await make();
      const plan = await harness.prepareHome(spec);
      for (const file of plan.files) expect(file.startsWith(`${spec.home}/`)).toBe(true);
    });
    test('S42 homeFor names one absolute home per ferret, and prepareHome refuses any other home', async () => {
      const { harness, spec } = await make();
      const own = await harness.homeFor(spec.ferret);
      const other = await harness.homeFor(ferretId(`${spec.ferret}-other`));
      expect(own).toBe(spec.home);
      expect(own.startsWith('/')).toBe(true);
      expect(other).not.toBe(own);
      expect(other.startsWith(`${own}/`) || own.startsWith(`${other}/`)).toBe(false);
      await expect(harness.prepareHome({ ...spec, home: other })).rejects.toBeDefined();
    });
    test('start runs through the runner it is given and stop ends it', async () => {
      const { harness, runner, spec } = await make();
      const started = await harness.start(spec, runner, emptyChildEnvironment());
      if (!started.ok) throw new Error('start refused');
      expect(await runner.alive(started.value.running.handle)).toBe(true);
      await harness.stop(spec.ferret, started.value.running.handle, runner, 'now');
      expect(await runner.alive(started.value.running.handle)).toBe(false);
    });
    test('facts: a harness says who it is as plain data — a name, plain file names, a parser id and a catalog half', async () => {
      const { harness } = await make();
      const { facts } = harness;
      const plainName = /^[A-Za-z0-9._-]+$/u;
      expect(facts.displayName.trim()).not.toBe('');
      expect(facts.instructionFile).toMatch(plainName);
      expect(facts.mcp.file).toMatch(plainName);
      expect(['json', 'toml']).toContain(facts.mcp.format);
      // The skills folder is one relative name in the harness's home, never a path out of it.
      expect(facts.skillsDir).toMatch(plainName);
      expect(facts.transcriptFormat.trim()).not.toBe('');
      expect(facts.catalogHalf.trim()).not.toBe('');
    });
    test('harness-refusals: a harness’s turn stop, when it names one, is a closed stop key — never C-c', async () => {
      const { harness } = await make();
      if (harness.turnStop === undefined) return;
      expect(HARNESS_STOP_KEYS).toContain(harness.turnStop.key);
      expect(harness.turnStop.key).not.toBe('C-c');
      expect(typeof harness.turnStop.safeWhenIdle).toBe('boolean');
    });
    test('deliver is idempotent by message id', async () => {
      const subject = await make();
      const started = await subject.harness.start(subject.spec, subject.runner, emptyChildEnvironment());
      if (!started.ok) throw new Error('start refused');
      const message = { id: 'm1', text: 'hello' };
      const first = await subject.harness.deliver(subject.spec.ferret, started.value.running.handle, message);
      const second = await subject.harness.deliver(subject.spec.ferret, started.value.running.handle, message);
      if (subject.deliversElsewhere === true) {
        expect([first.status, second.status]).toEqual(['refused', 'refused']);
        expect(subject.deliveredCount('m1')).toBe(0);
        return;
      }
      expect(subject.deliveredCount('m1')).toBe(1);
    });
  });
}

// ─── login ────────────────────────────────────────────────────────────────────────────────────────────────────────

export class FakeLoginKind implements LoginKind {
  readonly fields = [{ id: 'key', label: 'API key', secret: true }];
  readonly harnesses: readonly HarnessKey[] = ['claude-code'];
  /** Present only when the fake was given an answer: a kind with no sign-in file has no `credential` member. */
  readonly credential?: LoginKind['credential'];
  constructor(
    readonly key: LoginKindKey = 'api-key',
    private readonly names?: readonly string[],
    answer?: LoginCredentialAnswer,
  ) {
    if (answer !== undefined) this.credential = async () => answer;
  }
  /** The logins a harness hinted ended, in order (`hintEnded`). */
  readonly hinted: string[] = [];
  hintEnded(login: string): void {
    this.hinted.push(login);
  }
  /** With no names given it holds every login, so a conformance run can ask about any name. */
  holds(login: string) {
    return this.names === undefined || this.names.includes(login);
  }
  async signIn() {
    return { kind: 'done' as const };
  }
  async status() {
    return { state: 'signed-in' as const };
  }
  async env(login: string): Promise<Readonly<Record<string, string>>> {
    return { ANTHROPIC_API_KEY: `\${secret:LOGIN_${login.toUpperCase().replaceAll('-', '_')}}` };
  }
}

/** Which environment entries a login kind returns, so the suite can hold EVERY credential-bearing one to a reference. */
export interface LoginEnvFixture {
  /** Entries that carry a credential: each value must be exactly one `${secret:NAME}` reference. */
  readonly credentialEnv: readonly string[];
  /** Entries that carry no credential (a base URL, a flag). An entry in neither list is refused. */
  readonly plainEnv?: readonly string[];
}

const WHOLE_SECRET_REFERENCE = new RegExp(`^${SECRET_REFERENCE_SOURCE}$`, 'u');

/**
 * Why a login's environment fails the values-as-references rule, one sentence per entry; empty when it passes. Every
 * credential-bearing entry must be a whole `${secret:NAME}` reference with no literal material beside it, and every
 * entry must be declared, so a literal credential cannot ride along next to a reference.
 */
export function loginEnvRefusals(env: Readonly<Record<string, string>>, fixture: LoginEnvFixture): readonly string[] {
  const refusals: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (fixture.credentialEnv.includes(key)) {
      if (!WHOLE_SECRET_REFERENCE.test(value))
        refusals.push(`${key} carries a credential that is not a \${secret:NAME} reference`);
    } else if (!(fixture.plainEnv ?? []).includes(key)) refusals.push(`${key} is not a declared environment entry`);
  }
  return refusals;
}

/** The `logins` conformance suite (§4.4): secret values only as `${secret:NAME}`, fields unique, a harness named. */
export function loginKindConformance(
  name: string,
  make: () => LoginKind | Promise<LoginKind>,
  fixture: LoginEnvFixture,
): void {
  describe(`login conformance: ${name}`, () => {
    test('field ids are unique and at least one harness can spend it', async () => {
      const login = await make();
      const ids = login.fields.map(field => field.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(login.harnesses.length).toBeGreaterThan(0);
    });
    test('credential, when a kind has one, answers a closed set: a shared file, nothing, or one sentence without a path', async () => {
      const login = await make();
      if (login.credential === undefined) return;
      for (const harness of login.harnesses) {
        const answer = await login.credential('work', harness);
        expect(['none', 'file', 'unavailable']).toContain(answer.kind);
        if (answer.kind === 'unavailable') {
          expect(answer.sentence.length).toBeGreaterThan(0);
          expect(answer.sentence).not.toContain('/');
        }
        // A shared credential is opaque: no field of its own, so no path and no value can ride on it.
        if (answer.kind === 'file') expect(Object.keys(answer.credential)).toEqual([]);
      }
    });
    test('env carries every credential-bearing entry only as a ${secret:NAME} reference', async () => {
      const login = await make();
      for (const harness of login.harnesses) {
        const env = await login.env('work', harness);
        expect(loginEnvRefusals(env, fixture)).toEqual([]);
        if (login.fields.some(field => field.secret))
          expect(Object.keys(env).some(key => fixture.credentialEnv.includes(key))).toBe(true);
      }
    });
  });
}

// ─── the Ferrets port and work folders ────────────────────────────────────────────────────────────────────────────

/**
 * One ferret's summary, as `GET /v1/ferrets/:ferretId` serves it: every default is a valid one, and the result is
 * parsed by the contract's own schema, so a test fixture a route could not serve fails here rather than hiding a drift.
 */
export const ferretSummary = (over: Readonly<Record<string, unknown>> & { readonly id: string }): FerretSummary =>
  FerretSummarySchema.parse({
    name: over.id,
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    folder: '/work/project',
    state: 'idle',
    createdAt: '2026-11-01T00:00:00.000Z',
    stateAt: '2026-11-01T00:00:00.000Z',
    ...over,
  });

/** An in-memory Ferrets port: lineage, `mayTouch`, start through nothing (records only). */
export class FakeFerrets implements FerretsApi {
  readonly #ferrets = new Map<FerretId, FerretSummary>();
  #paneLimits: readonly FerretPaneLimit[] = [];
  /** Every start request, stop and resume, in order, so a test can assert what reached the port. */
  readonly starts: StartRequest[] = [];
  readonly stops: { readonly ferret: FerretId; readonly how: 'polite' | 'now'; readonly reason?: string }[] = [];
  readonly resumes: { readonly ferret: FerretId; readonly message?: string }[] = [];
  #next = 0;

  add(summary: Partial<FerretSummary> & { readonly id: FerretId }): FerretSummary {
    const full: FerretSummary = {
      name: summary.id,
      role: summary.parent === undefined ? 'lead' : 'helper',
      harness: 'claude-code',
      runner: 'tmux',
      folder: '/work/project',
      state: 'idle',
      createdAt: T0,
      stateAt: T0,
      ...summary,
    };
    this.#archived.delete(full.id); // a new record under an archived id replaces it, as a start does
    this.#ferrets.set(full.id, full);
    return full;
  }
  /** The limits `paneLimits()` answers: what live panes prove (none until set). */
  setPaneLimits(limits: readonly FerretPaneLimit[]): void {
    this.#paneLimits = [...limits];
  }
  async paneLimits(): Promise<readonly FerretPaneLimit[]> {
    return this.#paneLimits;
  }
  setState(ferret: FerretId, state: FerretState): void {
    const current = this.#ferrets.get(ferret);
    if (current !== undefined) this.#ferrets.set(ferret, { ...current, state });
  }
  /** Live, else archived: the real `get` answers an archived ferret from its record on disk and brings nothing back. */
  async get(ferret: FerretId) {
    return this.#ferrets.get(ferret) ?? this.#archived.get(ferret);
  }
  readonly #archived = new Map<FerretId, FerretSummary>();
  readonly #harnesses = new Map<FerretId, FerretHarness>();
  /**
   * TEST ONLY: the harness a ferret opens on, for `harness` and `reading`. Without one both answer `undefined`: this fake
   * never invents a harness. A subclass that overrides `harness` keeps its own and never touches the archive.
   */
  plantHarness(ferret: FerretId, harness: FerretHarness): void {
    this.#harnesses.set(ferret, harness);
  }
  /**
   * TEST ONLY: the ferret leaves the live list (`list`, `resolve` still find it by id or name, `get` still answers it, as the
   * real one reads its record from disk); its documents (the harness) stay. An archived ferret is always `stopped`.
   */
  archive(ferret: FerretId): void {
    const found = this.#ferrets.get(ferret);
    if (found === undefined) return;
    this.#ferrets.delete(ferret);
    this.#archived.set(ferret, { ...found, state: 'stopped' });
  }
  /** The ferrets that are archived now, in the order they left. */
  archivedIds(): readonly FerretId[] {
    return [...this.#archived.keys()];
  }
  /**
   * The write door, as the real one is: OPENING AN ARCHIVED FERRET BRINGS IT BACK to the live list (a revive). A caller that
   * is a ferret must reach the target. Read a transcript through {@link FakeFerrets.reading}, which brings nothing back.
   */
  async harness(ferret: FerretId, caller?: FerretId): Promise<FerretHarness | undefined> {
    if (!this.#ferrets.has(ferret) && !this.#archived.has(ferret)) return undefined; // unknown: nothing to refuse or revive
    this.#mayReach(caller, ferret);
    const archived = this.#archived.get(ferret);
    if (archived !== undefined) {
      this.#archived.delete(ferret);
      this.#ferrets.set(ferret, archived);
    }
    return this.#harnesses.get(ferret);
  }
  /** The read-only door: held or archived, it answers the transcript and brings nothing back (an unknown ferret: `undefined`). */
  async reading(ferret: FerretId, caller?: FerretId): Promise<FerretReading | undefined> {
    if (!this.#ferrets.has(ferret) && !this.#archived.has(ferret)) return undefined;
    this.#mayReach(caller, ferret);
    const harness = this.#harnesses.get(ferret);
    return harness === undefined
      ? undefined
      : { transcript: harness.transcript, transcriptBytes: harness.transcriptBytes };
  }
  #mayReach(caller: FerretId | undefined, target: FerretId): void {
    if (caller !== undefined && !this.#mayTouchAny(caller, target))
      throw new ApiError(403, `a ferret acts only on itself and its helpers, and ${target} is neither`, 'forbidden');
  }
  /** `mayTouch` over the live AND the archived ferrets: the lineage index outlives the live list. */
  #mayTouchAny(caller: FerretId, target: FerretId): boolean {
    for (
      let at: FerretId | undefined = target;
      at !== undefined;
      at = (this.#ferrets.get(at) ?? this.#archived.get(at))?.parent
    )
      if (at === caller) return true;
    return false;
  }
  async launchFacts(ferret: FerretId) {
    const found = await this.get(ferret);
    return found?.model === undefined
      ? undefined
      : { model: found.model, ...(found.effort === undefined ? {} : { effort: found.effort }) };
  }
  async moveKeep(ferret: FerretId) {
    return await this.launchFacts(ferret);
  }
  /** An exact id, else the one ferret holding the name (case-insensitive, a leading `:` dropped); two holders are ambiguous. */
  async resolve(reference: string): Promise<FerretAddress> {
    const exact = reference.trim();
    if (this.#ferrets.has(exact as FerretId) || this.#archived.has(exact as FerretId))
      return { kind: 'ferret', id: exact as FerretId };
    const name = exact.replace(/^:/u, '').toLowerCase();
    const holders = [...this.#ferrets.values(), ...this.#archived.values()].filter(
      f => name !== '' && f.name.toLowerCase() === name,
    );
    const [only] = holders;
    if (only === undefined) return { kind: 'unknown' };
    if (holders.length === 1) return { kind: 'ferret', id: only.id };
    return {
      kind: 'ambiguous',
      message: `the name ${name} is held by ${holders.length} sessions: ${holders.map(h => h.id).join(', ')}`,
    };
  }
  async list(
    filter: {
      readonly state?: FerretState;
      readonly parent?: FerretId;
      readonly pack?: PackId;
      readonly live?: true;
    } = {},
  ) {
    return [...this.#ferrets.values()].filter(
      f =>
        (filter.state === undefined || f.state === filter.state) &&
        (filter.live === undefined || f.state !== 'stopped') &&
        (filter.parent === undefined || f.parent === filter.parent) &&
        (filter.pack === undefined || f.pack === filter.pack),
    );
  }
  mayTouch(caller: FerretId, target: FerretId): boolean {
    return this.#mayTouchAny(caller, target);
  }
  harnesses(): readonly HarnessKey[] {
    return [...HARNESS_PLUGIN_IDS];
  }
  harnessFacts(key: HarnessKey): HarnessFacts | undefined {
    return this.harnesses().includes(key) ? FAKE_HARNESS_FACTS : undefined;
  }
  children(ferret: FerretId): readonly FerretId[] {
    return [...this.#ferrets.values()].filter(f => f.parent === ferret).map(f => f.id);
  }
  /** The ids reserved so far, by request id: the same id and digest answer the same ferret, another digest is refused. */
  readonly #reserved = new Map<string, { readonly digest: string; readonly ferret: FerretId }>();
  async reserve(
    requestId: string,
    digest: string,
  ): Promise<Result<FerretId, { readonly code: 'digest-mismatch' } | StartFailure>> {
    const held = this.#reserved.get(requestId);
    if (held !== undefined) return held.digest === digest ? ok(held.ferret) : err({ code: 'digest-mismatch' });
    this.#next += 1;
    const ferret = ferretId(`f${this.#next}`);
    this.#reserved.set(requestId, { digest, ferret });
    return ok(ferret);
  }
  async reservationOf(requestId: string): Promise<StartReservation | undefined> {
    const held = this.#reserved.get(requestId);
    return held === undefined ? undefined : { requestId, ferret: held.ferret, state: this.#stateOf(held.ferret) };
  }
  async reservationsWith(prefix: string): Promise<readonly StartReservation[]> {
    return [...this.#reserved]
      .filter(([requestId]) => requestId.startsWith(prefix))
      .map(([requestId, held]) => ({ requestId, ferret: held.ferret, state: this.#stateOf(held.ferret) }));
  }
  #stateOf(ferret: FerretId): StartReservation['state'] {
    const held = this.#ferrets.get(ferret);
    if (held === undefined) return 'reserved';
    return held.state === 'stopped' ? 'gone' : 'launched';
  }
  async start(request: StartRequest): Promise<Result<FerretId, StartFailure>> {
    this.starts.push(request);
    this.#next += 1;
    const id = ferretId(`f${this.#next}`);
    // The start options the real summary carries (`summaryOf`): its model, task, label and title.
    const { model, card: task, label, title } = request.options ?? {};
    this.add({
      id,
      name: request.name ?? id,
      folder: request.folder,
      state: 'starting',
      ...(request.parent === undefined ? {} : { parent: request.parent }),
      ...(model === undefined ? {} : { model }),
      ...(task === undefined ? {} : { card: task }),
      ...(label === undefined ? {} : { label }),
      ...(title === undefined ? {} : { title }),
    });
    return ok(id);
  }
  /** Every ferret's queue, so a test can see work wait behind work on the SAME ferret (the real queue's one rule). */
  readonly #queues = new Map<FerretId, Promise<unknown>>();
  async exclusive<T>(ferret: FerretId, work: () => Promise<T>): Promise<T> {
    const result = (this.#queues.get(ferret) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.#queues.set(ferret, result);
    return await result;
  }
  /** Each ferret's launch identity (the pane it holds): a relaunch is a new one. */
  readonly #launches = new Map<FerretId, number>();
  /** How many of a ferret's next stops fail the way a real one does: the harness stop throws and the ferret stays live. */
  readonly #failing = new Map<FerretId, number>();
  /** TEST ONLY: the launch the ferret is in now (what `ferret.stop_intent` carries as `launch`). */
  launchOf(ferret: FerretId): string {
    return `pane-${ferret}-${this.#launches.get(ferret) ?? 0}`;
  }
  /** TEST ONLY: a relaunch completed: the ferret is live again in a NEW launch. */
  relaunch(ferret: FerretId): void {
    this.#launches.set(ferret, (this.#launches.get(ferret) ?? 0) + 1);
    this.setState(ferret, 'working');
  }
  /** TEST ONLY: the next `times` stops of this ferret reject, as Ferrets does when its harness stop fails, leaving it live. */
  failStops(ferret: FerretId, times: number): void {
    this.#failing.set(ferret, times);
  }
  async stop(ferret: FerretId, how: 'polite' | 'now' = 'polite', reason?: string, only?: StopOnly) {
    const current = this.#ferrets.get(ferret);
    if (only !== undefined) {
      // The real conditional stop's order: a stopped ferret is left alone, then the launch, then the caller's own check.
      if (current === undefined || current.state === 'stopped') return;
      if (only.launch !== this.launchOf(ferret)) throw new ApiError(409, 'no longer in that launch', STOP_LAUNCH_MOVED);
      if (only.confirm !== undefined && (await only.confirm().catch(() => false)) !== true)
        throw new ApiError(409, 'the stop was called off', STOP_DECLINED);
    }
    this.stops.push({ ferret, how, ...(reason === undefined ? {} : { reason }) });
    const failing = this.#failing.get(ferret) ?? 0;
    if (failing > 0) {
      this.#failing.set(ferret, failing - 1);
      throw new Error('the harness could not stop the ferret');
    }
    this.setState(ferret, 'stopped');
  }
  /** The ferret's own background jobs, by ferret (TEST ONLY: see {@link setBackgroundJobs}). */
  readonly #jobs = new Map<FerretId, readonly AgentJob[]>();
  /** TEST ONLY: a ferret whose jobs cannot be read answers this rejection instead. */
  unreadableJobs: Error | undefined;
  /** TEST ONLY: the jobs the ferret's tool shell left running. */
  setBackgroundJobs(ferret: FerretId, jobs: readonly AgentJob[]): void {
    this.#jobs.set(ferret, jobs);
  }
  async backgroundJobs(ferret: FerretId): Promise<readonly AgentJob[]> {
    if (this.unreadableJobs !== undefined) throw this.unreadableJobs;
    return this.#jobs.get(ferret) ?? [];
  }
  /** TEST ONLY: why every move would be refused before its safety check; the move itself is refused by {@link refusal}. */
  refusedBefore: string | undefined;
  async moveRefusal(): Promise<string | undefined> {
    return this.refusedBefore;
  }
  /** TEST ONLY: jobs that a stop does not end, by pid. */
  readonly unstoppable = new Set<number>();
  async stopBackgroundJobs(ferret: FerretId, stillMay: () => Promise<boolean>): Promise<StoppedAgentJobs> {
    const jobs = await this.backgroundJobs(ferret);
    if (jobs.length === 0 || !(await stillMay())) return { stopped: [], survivors: [] };
    const survivors = jobs.filter(job => this.unstoppable.has(job.pid));
    this.#jobs.set(ferret, survivors);
    return { stopped: jobs.filter(job => !this.unstoppable.has(job.pid)), survivors };
  }
  async resume(
    ferret: FerretId,
    message: string | undefined,
    _options: ResumeOptions,
  ): Promise<Result<FerretId, StartFailure>> {
    if (!this.#ferrets.has(ferret)) return err({ code: 'failed', reason: 'no such ferret' });
    this.resumes.push({ ferret, ...(message === undefined ? {} : { message }) });
    this.setState(ferret, 'starting');
    return ok(ferret);
  }
  async workFolder(ferret: FerretId): Promise<{ readonly folder: string } | undefined> {
    const summary = this.#ferrets.get(ferret);
    return summary?.folder === undefined ? undefined : { folder: summary.folder };
  }
  readonly #handles = new Map<FerretId, RunnerHandle>();
  async attach(ferret: FerretId, handle: RunnerHandle): Promise<Result<FerretId, StartFailure>> {
    if (!this.#ferrets.has(ferret)) return err({ code: 'failed', reason: 'no such ferret' });
    this.setState(ferret, 'working');
    this.#handles.set(ferret, handle);
    return ok(ferret);
  }
  async handle(ferret: FerretId): Promise<RunnerHandle | undefined> {
    return this.#ferrets.get(ferret)?.state === 'stopped' ? undefined : this.#handles.get(ferret);
  }
  async sitrep(ferret: FerretId): Promise<Sitrep | undefined> {
    const summary = this.#ferrets.get(ferret);
    return summary === undefined ? undefined : { ferret: summary, lines: [], blockers: [] };
  }
  readonly #summaries = new Map<FerretId, string>();
  /** TEST ONLY: what a ferret's `signal done` wrote to its `summary.md`. */
  setSummary(ferret: FerretId, text: string): void {
    this.#summaries.set(ferret, text);
  }
  async summary(ferret: FerretId): Promise<string | undefined> {
    return this.#ferrets.get(ferret)?.state === 'stopped' ? this.#summaries.get(ferret) : undefined;
  }
  readonly #workBranches = new Map<FerretId, FerretWorkBranch>();
  /** TEST ONLY: what `workBranch(ferret)` answers (an unset ferret answers `not-git`). */
  setWorkBranch(ferret: FerretId, branch: FerretWorkBranch): void {
    this.#workBranches.set(ferret, branch);
  }
  async workBranch(ferret: FerretId): Promise<FerretWorkBranch | undefined> {
    return this.#ferrets.has(ferret) ? (this.#workBranches.get(ferret) ?? { state: 'not-git' }) : undefined;
  }
  readonly #causes = new Map<FerretId, FerretCausesRead>();
  #bootId: string | undefined;
  /**
   * TEST ONLY: what `causes(ferret)` answers for a ferret: a clean read, a damaged one, no file, or no ledger. A ferret that is
   * known and was never set reads clean and empty; an unknown one is `absent`.
   */
  setCauses(ferret: FerretId, causes: FerretCausesRead): void {
    this.#causes.set(ferret, causes);
  }
  /** TEST ONLY: the machine boot id `bootId()` answers (unset: the host cannot say). */
  setBootId(bootId: string | undefined): void {
    this.#bootId = bootId;
  }
  async causes(ferret: FerretId): Promise<FerretCausesRead> {
    if (!this.#ferrets.has(ferret)) return { kind: 'absent' };
    return this.#causes.get(ferret) ?? { kind: 'read', causes: [] };
  }
  async bootId(): Promise<string | undefined> {
    return this.#bootId;
  }
  #worktrees: readonly ManagedWorktreeSummary[] = [];
  /** TEST ONLY: the managed worktree registry `managedWorktrees()` answers. */
  setManagedWorktrees(rows: readonly ManagedWorktreeSummary[]): void {
    this.#worktrees = rows;
  }
  async managedWorktrees(): Promise<readonly ManagedWorktreeSummary[]> {
    return this.#worktrees;
  }
  /** TEST ONLY: every `relocateWorktrees(from, to)` asked, in order. */
  readonly relocations: { readonly from: string; readonly to: string }[] = [];
  async relocateWorktrees(from: string, to: string): Promise<void> {
    this.relocations.push({ from, to });
  }
  readonly #prompts = new Map<FerretId, FerretPrompt>();
  /** TEST ONLY: what a ferret's pane is asking, as the real service serves it (already masked). */
  setPrompt(ferret: FerretId, prompt: FerretPrompt): void {
    this.#prompts.set(ferret, prompt);
  }
  /** As the real service: `undefined` for an unknown ferret, a 403 for a caller that may not touch it, `{}` when nothing is recorded. */
  async prompt(ferret: FerretId, caller?: FerretId): Promise<FerretPrompt | undefined> {
    if (!this.#ferrets.has(ferret)) return undefined;
    if (caller !== undefined && !this.mayTouch(caller, ferret))
      throw new ApiError(403, `a ferret acts only on itself and its helpers, and ${ferret} is neither`, 'forbidden');
    return this.#prompts.get(ferret) ?? {};
  }
  readonly #compactAt = new Map<FerretId, CompactAt>();
  /** As the real service: `undefined` for an unknown ferret or one that recorded none, a 403 for a caller that may not touch it. */
  async compactAt(ferret: FerretId, caller?: FerretId): Promise<CompactAt | undefined> {
    if (!this.#ferrets.has(ferret)) return undefined;
    if (caller !== undefined && !this.mayTouch(caller, ferret))
      throw new ApiError(403, `a ferret acts only on itself and its helpers, and ${ferret} is neither`, 'forbidden');
    return this.#compactAt.get(ferret);
  }
  /** As the real service: parsed with the schema (400), 404 for an unknown ferret, 403 for a caller that may not touch it. */
  async setCompactAt(ferret: FerretId, value: CompactAt | undefined, caller?: FerretId): Promise<void> {
    if (!this.#ferrets.has(ferret)) throw new ApiError(404, `no ferret ${ferret}`, 'not-found');
    if (caller !== undefined && !this.mayTouch(caller, ferret))
      throw new ApiError(403, `a ferret acts only on itself and its helpers, and ${ferret} is neither`, 'forbidden');
    const parsed = value === undefined ? undefined : CompactAtSchema.safeParse(value);
    if (parsed !== undefined && !parsed.success)
      throw new ApiError(400, parsed.error.issues[0]?.message ?? 'not a compact-at value', 'invalid_compact_at');
    if (parsed === undefined) this.#compactAt.delete(ferret);
    else this.#compactAt.set(ferret, parsed.data);
  }
  readonly #controls = new Map<FerretId, Partial<AgentControl>>();
  /** TEST ONLY: what one ferret may control, over today's defaults. */
  setAgentControl(ferret: FerretId, control: Partial<AgentControl>): void {
    this.#controls.set(ferret, control);
  }
  async agentControl(ferret: FerretId): Promise<AgentControl> {
    if (!this.#ferrets.has(ferret)) return NO_AGENT_CONTROL;
    return { ...DEFAULT_AGENT_CONTROL, ...this.#controls.get(ferret) };
  }
  #autoResume: AutoResumeReport | null = null;
  /** TEST ONLY: what the last auto-resume pass did, as the Machine view reads it; `null` (the default) is no pass yet. */
  setLastAutoResume(report: AutoResumeReport | null): void {
    this.#autoResume = report;
  }
  async lastAutoResume(): Promise<AutoResumeReport | null> {
    return this.#autoResume;
  }
  #ownKillFolder: string | undefined;
  /** TEST ONLY: the folder `ownKillFolder()` answers (`undefined`, the default: no pair of files). */
  setOwnKillFolder(folder: string | undefined): void {
    this.#ownKillFolder = folder;
  }
  async ownKillFolder(): Promise<string | undefined> {
    return this.#ownKillFolder;
  }
  #runtimeRecords: readonly FerretRuntimeRecord[] = [];
  /** Every re-point asked of `repointRuntime`, in order. */
  readonly repoints: FerretRuntimeRename[] = [];
  /** TEST ONLY: the ferrets `runtimeRecords()` answers (none until set). */
  setRuntimeRecords(records: readonly FerretRuntimeRecord[]): void {
    this.#runtimeRecords = [...records];
  }
  async runtimeRecords(): Promise<readonly FerretRuntimeRecord[]> {
    return this.#runtimeRecords;
  }
  /** Moves the planted records that name the old runtime (by name or wrapper), as Ferrets does; answers how many. */
  async repointRuntime(rename: FerretRuntimeRename): Promise<number> {
    this.repoints.push(rename);
    let moved = 0;
    this.#runtimeRecords = this.#runtimeRecords.map(record => {
      const agent =
        record.agent === rename.from ? rename.to : record.agent === rename.fromWrapper ? rename.toWrapper : undefined;
      const executable = record.executable === rename.fromWrapper ? rename.toWrapper : undefined;
      if (agent === undefined && executable === undefined) return record;
      moved += 1;
      return { ...record, agent: agent ?? record.agent, ...(executable === undefined ? {} : { executable }) };
    });
    return moved;
  }
  readonly #turns = new Map<FerretId, readonly TurnUsage[]>();
  /** TEST ONLY: the turns one ferret's harness reports; a ferret with none planted reads as spending nothing. */
  setTurnUsage(ferret: FerretId, turns: readonly TurnUsage[]): void {
    this.#turns.set(ferret, turns);
  }
  /** TEST ONLY: this ferret's harness cannot be asked (off, or the reader threw): `turnUsage` answers undefined. */
  forgetTurnUsage(ferret: FerretId): void {
    this.#unreadable.add(ferret);
  }
  readonly #unreadable = new Set<FerretId>();
  readonly #evidence = new Map<FerretId, FerretIngestEvidence>();
  readonly #logins = new Map<FerretId, FerretLoginTimeline>();
  /** TEST ONLY: what one ferret's own documents say for the insights index (its selected model, its send counter). */
  setIngestEvidence(ferret: FerretId, evidence: Partial<FerretIngestEvidence>): void {
    this.#evidence.set(ferret, {
      selectedModel: null,
      turns: null,
      startedAt: null,
      contextWindow: null,
      contextEndPercent: null,
      contextTokens: null,
      ...evidence,
    });
  }
  async ingestEvidence(ferret: FerretId): Promise<FerretIngestEvidence | undefined> {
    return this.#evidence.get(ferret);
  }
  /** TEST ONLY: the sign-in timeline one ferret's session document yields; unset, the ferret stayed on the login it holds. */
  setLoginTimeline(ferret: FerretId, timeline: FerretLoginTimeline): void {
    this.#logins.set(ferret, timeline);
  }
  async loginTimeline(ferret: FerretId): Promise<FerretLoginTimeline | undefined> {
    const summary = this.#ferrets.get(ferret);
    if (summary === undefined || this.#unreadable.has(ferret)) return undefined;
    return this.#logins.get(ferret) ?? { first: summary.login, changes: [], transcripts: 1, launches: 0 };
  }
  async turnUsage(ferret: FerretId, since?: Instant): Promise<readonly TurnUsage[] | undefined> {
    if (!this.#ferrets.has(ferret) || this.#unreadable.has(ferret)) return undefined;
    const turns = this.#turns.get(ferret) ?? [];
    return since === undefined ? turns : turns.filter(turn => turn.at >= since);
  }
}

/** `mayTouch` conformance: itself, its helpers (transitively), never its parent, a sibling or a stranger. */
export function mayTouchConformance(
  name: string,
  make: () => { readonly ferrets: FerretsApi; add(id: FerretId, parent?: FerretId): void },
): void {
  describe(`ferret lineage conformance: ${name}`, () => {
    test('a ferret touches only its own; a lead also its helpers’', () => {
      const subject = make();
      const [lead, helper, grandHelper, sibling, stranger] = ['lead', 'helper', 'grand', 'sibling', 'stranger'].map(
        ferretId,
      ) as [FerretId, FerretId, FerretId, FerretId, FerretId];
      subject.add(lead);
      subject.add(helper, lead);
      subject.add(grandHelper, helper);
      subject.add(sibling, lead);
      subject.add(stranger);
      expect(subject.ferrets.mayTouch(lead, lead)).toBe(true);
      expect(subject.ferrets.mayTouch(lead, helper)).toBe(true);
      expect(subject.ferrets.mayTouch(lead, grandHelper)).toBe(true);
      expect(subject.ferrets.mayTouch(helper, lead)).toBe(false);
      expect(subject.ferrets.mayTouch(helper, sibling)).toBe(false);
      expect(subject.ferrets.mayTouch(stranger, lead)).toBe(false);
    });
  });
}

/** Work folders over a fixed map; refuses `..`, paths outside the folder and unknown ferrets. */
export class FakeWorkFolders implements WorkFolders {
  constructor(private readonly folders: ReadonlyMap<FerretId, string>) {}
  folderOf(ferret: FerretId): FencedPath | undefined {
    const folder = this.folders.get(ferret);
    return folder === undefined ? undefined : fenced(folder);
  }
  check(ferret: FerretId, path: string): Result<FencedPath, FolderRefusal> {
    const folder = this.folders.get(ferret);
    if (folder === undefined) return err('unknown_ferret');
    if (path.split('/').includes('..')) return err('outside');
    const absolute = path.startsWith('/') ? path : `${folder}/${path}`;
    return absolute === folder || absolute.startsWith(`${folder}/`) ? ok(fenced(absolute)) : err('outside');
  }
}

export function workFoldersConformance(
  name: string,
  make: () => { readonly folders: WorkFolders; readonly ferret: FerretId; readonly folder: string },
): void {
  describe(`work folders conformance: ${name}`, () => {
    test('a path inside the ferret’s folder is accepted; outside, `..` and an unknown ferret are refused', () => {
      const { folders, ferret, folder } = make();
      expect(folders.check(ferret, `${folder}/src/a.ts`).ok).toBe(true);
      expect(folders.check(ferret, 'src/a.ts').ok).toBe(true);
      expect(folders.check(ferret, '/etc/passwd')).toEqual(err('outside'));
      expect(folders.check(ferret, `${folder}/../other`).ok).toBe(false);
      expect(folders.check(ferretId('nobody'), `${folder}/a`)).toEqual(err('unknown_ferret'));
      expect(folders.folderOf(ferretId('nobody'))).toBeUndefined();
    });
  });
}

/**
 * A stand-in Runtimes' `runtime.start` answer for a Ferrets half booted whole. A start that names a LOGIN is checked by
 * `login` (a login switched off or over its budget is refused) and, with no Runtimes taking the hook, is refused rather
 * than spent, so a fixture that starts on a login holds a plugin `runtimes` providing this one. It lets every login
 * through and resolves no runtime.
 */
export class FakeRuntimeStart implements RuntimeStartSource {
  async login(): Promise<LoginStartResolution> {
    return { ok: true };
  }

  async resolve(runtime: string): Promise<RuntimeStartResolution> {
    return { ok: false, sentence: `no runtime ${runtime} on this fixture` };
  }
}
export { HAND_OVER_COMMANDS, PASSING_COMMANDS } from './hand-over-commands.ts';
