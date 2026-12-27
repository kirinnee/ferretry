import type { PluginId } from './ids.ts';

/** A glossary entry (§1.3): one meaning per word; owned once (`words` check). */
export interface Word {
  readonly word: string;
  readonly means: string;
  readonly insteadOf?: readonly string[];
}

/** Who an instruction is for. */
export interface InstructionWhen {
  readonly role?: 'any' | 'lead' | 'helper';
  readonly harness?: string;
  /** Only while this plugin runs, or only while it does not: words about a plugin that is off never reach a ferret. Judged once, at the boot. */
  readonly withPlugin?: string;
  readonly withoutPlugin?: string;
}

export interface InstructionEntry {
  readonly plugin: PluginId;
  readonly id: string;
  /** Markdown text, already read from the plugin's `instructions/<file>.md`. */
  readonly text: string;
  readonly when: InstructionWhen;
}

export interface NavEntry {
  readonly plugin: PluginId;
  readonly screen: string;
  readonly label: string;
  readonly icon?: string;
  readonly order: number;
}

export interface DoctorEntry {
  readonly plugin: PluginId;
  readonly id: string;
}

export interface OnboardingEntry {
  readonly plugin: PluginId;
  readonly id: string;
  readonly title: string;
  readonly order: number;
  readonly side?: 'daemon' | 'client';
  readonly group?: string;
  /** See `OnboardingDecl.stepHost`. */
  readonly stepHost?: true;
  /** See `OnboardingDecl.informational`. */
  readonly informational?: true;
  /** See `OnboardingDecl.asked`. */
  readonly asked?: false;
}

/** Frozen after every build (§7.6 step 5). */
export interface PostBuildSnapshot {
  /** The texts for the plugins that run on this computer, judged once at the boot. */
  readonly instructions: readonly InstructionEntry[];
  /**
   * EVERY started plugin's text with its `when`, in the same order, whichever plugins run: the ONE reader is a launch of a ferret for which a
   * plugin's mode is off, which decides per ferret (`runs` minus what is off for it). Nobody else may read it: `instructions` is the answer.
   */
  readonly variants?: readonly InstructionEntry[];
  /** The ids of the plugins that run (the set `instructions` was judged against). */
  readonly runs?: readonly string[];
  readonly words: readonly (Word & { readonly plugin: PluginId })[];
  readonly nav: readonly NavEntry[];
  readonly doctor: readonly DoctorEntry[];
  readonly onboarding: readonly OnboardingEntry[];
}

/** What one plugin's earlier onboarding answers left for its later pages, e.g. `{ importMode: 'everything' }`. */
export type StepSegmentMemory = Readonly<Record<string, string | number | boolean | undefined>>;

/**
 * What the onboarding shell hands a page it draws as a step (`PanelProps.step`). A page never imports the shell: it
 * tells the host what it decided. `ready` lifts the loading cover; `skip` moves on with nothing drawn; `done` records
 * the answer; `busy` shows a label and locks Next during a long act. It lives here, beside `OnboardingEntry`, because
 * `PanelProps` (the kernel's) carries it and a contract may import only the kernel's contract leaf; the onboarding
 * contract re-exports it with its own words (`step-host.ts`).
 */
export interface StepAct {
  /** The page's own answer, a verb that says the result ("Add a passkey", "Sign in to Codex"). */
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  /** Working: the primary keeps its place and shows the spinner (`busyLabel` while it works). */
  readonly busy?: boolean;
  readonly busyLabel?: string;
  /** The one quiet action beside the primary ("Not now"); never *Skip for now*, which is the frame's. */
  readonly quiet?: { readonly label: string; readonly onClick: () => void; readonly disabled?: boolean };
}

/** What a page puts in the frame's heading in place of its manifest title: the question it asks NOW, one line, and how the ferret looks. */
export interface StepWords {
  readonly title?: string;
  readonly line?: string;
  readonly pose?: 'sit' | 'wave' | 'think' | 'worried' | 'cheer';
}

export interface StepHost {
  readonly phase: 'daemon' | 'client';
  /** More than one daemon, or a subset of the paired ones, makes the shell highlight the step. */
  readonly appliesTo: readonly { readonly daemon: string; readonly name: string }[];
  readonly segment: StepSegmentMemory;
  /**
   * The plugin ids of the AI tools ticked on "Which AI tools" in THIS run (read-only; `undefined` until that page was
   * answered, e.g. after a reload). A page that is not itself a tool's page reads it to leave an unticked tool alone.
   */
  readonly picked?: readonly string[] | undefined;
  /**
   * Adds to this plugin's segment memory for its later pages: held in memory for this run only; never stored, never a
   * secret.
   */
  remember(patch: StepSegmentMemory): void;
  ready(): void;
  skip(why: 'not-needed' | 'already-set'): void;
  /**
   * "This page is not needed for THIS run, given the answers so far": the run passes over it in both directions. Unlike
   * `skip`, it is NOT recorded on the machine and survives nothing (run-only, like the segment memory): see rule 7 in the
   * onboarding contract's `step-host.ts`.
   */
  notNeeded(): void;
  done(): void;
  busy(label: string | null): void;
  /**
   * "My own button answers this page": while `true` the footer draws no Next (Back and Later stay), so the page's own primary is the
   * one way forward. Optional so a host that has no footer need not implement it; a page calls it `holdNext?.(false)` when its
   * answer is in.
   */
  holdNext?(held: boolean): void;
  /**
   * "My act IS the answer": the footer's primary becomes this act (and its one quiet action) INSTEAD of Next, so a page never draws
   * a second primary in its body. `act(null)` gives the footer back to Next. This is `holdNext` made the rule: while an act is set
   * the footer draws no Next. Optional so a host that has no footer need not implement it.
   */
  act?(spec: StepAct | null): void;
  /**
   * The words over the page while it asks this question ("Sign in to Codex"); `say(null)` gives the heading back to the manifest title.
   * Optional so a host without a frame need not implement it.
   */
  say?(words: StepWords | null): void;
  /**
   * Registers what the footer's Next must SAVE before it moves on (null clears it). On Next the shell runs it under
   * busy('Saving…'): resolved → done() is recorded and the flow moves on; rejected with an Error → the page stays, the
   * error's message shows on the page, Next stays enabled to try again. A page calls it whenever its pick changes.
   */
  commit(save: (() => Promise<void>) | null): void;
  next(): void;
  back(): void;
}
