/**
 * The OnboardingApi over the kernel ports: state through `StatePort`, time through `Clock`, redraws through `Events`.
 * Everything is injected; nothing here reads a clock or a file by itself.
 */
import type { Clock, EventsPort, OnboardingEntry, StatePort } from '@ferretry/kernel/contract';
import {
  ONBOARDING_PROGRESS,
  OnboardingChanged,
  type HarnessView,
  type OnboardingApi,
  type OnboardingView,
  type Progress,
  type StepAnswerRequest,
  type StepView,
  sideOf,
} from '../../contract/index.ts';
import { answeredKeys, EMPTY_PROGRESS, findEntry, joinProgress, splitStepKey, viewOf, withAnswer } from './steps.ts';

export interface OnboardingServiceDeps {
  /** The snapshot's steps, asked on every call: the snapshot is not frozen until the build ends. */
  readonly entries: () => readonly OnboardingEntry[];
  /** Whether this machine has a runtime (Runtimes' `list` is not empty); false when Runtimes is off or unreadable. */
  readonly setUp: () => Promise<boolean>;
  /** The harnesses installed on this machine; none when Ferrets is off. */
  readonly harnesses?: () => readonly HarnessView[] | Promise<readonly HarnessView[]>;
  readonly state: StatePort;
  readonly clock: Clock;
  readonly events: EventsPort;
}

/** `progress.json` could not be read; the sentence is the store's own (§9.3). */
export class ProgressDamaged extends Error {
  constructor(readonly sentence: string) {
    super(sentence);
    this.name = 'ProgressDamaged';
  }
}

export class OnboardingService implements OnboardingApi {
  constructor(private readonly deps: OnboardingServiceDeps) {}

  async view(): Promise<OnboardingView> {
    return viewOf(
      this.deps.entries(),
      await this.#progress(),
      await this.deps.setUp(),
      (await this.deps.harnesses?.()) ?? [],
    );
  }

  async answer(plugin: string, step: string, answer: StepAnswerRequest): Promise<StepView | undefined> {
    const entries = this.deps.entries();
    const entry = findEntry(entries, plugin, step);
    // A client step is answered on the device's ledger; the daemon records nothing for it (it is "unknown" here).
    if (entry === undefined || sideOf(entry) === 'client') return undefined;
    const at = this.deps.clock.now();
    const written = await this.deps.state.update(ONBOARDING_PROGRESS, current =>
      withAnswer(current, plugin, step, answer, at),
    );
    if (!written.ok) throw new ProgressDamaged(written.error.sentence);
    this.deps.events.publish(OnboardingChanged, { plugin, step });
    return joinProgress(entries, written.value).find(view => view.plugin === plugin && view.id === step);
  }

  async reset(): Promise<void> {
    const before = await this.#progress();
    await this.deps.state.write(ONBOARDING_PROGRESS, EMPTY_PROGRESS as Progress);
    for (const key of answeredKeys(before)) {
      const parts = splitStepKey(key);
      if (parts !== undefined) this.deps.events.publish(OnboardingChanged, parts);
    }
  }

  async #progress(): Promise<Progress | undefined> {
    const read = await this.deps.state.read(ONBOARDING_PROGRESS);
    if (!read.ok) throw new ProgressDamaged(read.error.sentence);
    return read.value;
  }
}
