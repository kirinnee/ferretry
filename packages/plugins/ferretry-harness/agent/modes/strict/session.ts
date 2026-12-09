import { compact, type CompactOutcome, type Summarize } from './compaction/compact.ts';
import { type EnvironmentFacts, type ProjectReference, systemParts } from './families.ts';
import { type InstructionFs, type InstructionSearch, instructionParts } from './instructions.ts';
import type { Message, ModelInfo } from './model.ts';
import { prune } from './prune.ts';
import { applyReminders, type PlanMode } from './reminders.ts';
import { isLastStep, withMaxSteps } from './steps.ts';

export interface StrictConfig {
  readonly model: ModelInfo;
  readonly env: EnvironmentFacts;
  /** The agent the session runs as; `build` unless a plan flow is wired. */
  readonly agent?: string;
  /** The most model steps one user turn may take; undefined = no limit. */
  readonly maxSteps?: number;
  readonly planMode?: PlanMode;
  /** The ferret's own compaction trigger in tokens (`LaunchSpec.compactAt`); undefined = automatic. */
  readonly compactAt?: number;
  /** Automatic compaction (default on); the person's explicit compaction ignores it. */
  readonly autoCompact?: boolean;
  readonly instructions?: { readonly fs: InstructionFs; readonly search: InstructionSearch };
  /** Instruction files already read by the host, as system parts; used instead of `instructions` when set. */
  readonly instructionParts?: () => Promise<readonly string[]>;
  readonly references?: readonly ProjectReference[];
  readonly mcpInstructions?: string;
  /** The verbose skill list (the `skill` tool's own block); undefined when the skill tool is off. */
  readonly skills?: string;
  /** The model call that writes a summary. */
  readonly summarize: Summarize;
  /** Estimated tokens the tool definitions add to every request. */
  readonly toolsTokens: () => number;
  readonly newId: () => string;
  readonly now: () => number;
}

/** What a compaction did, ready to journal. */
interface CompactionRecord {
  readonly trigger: 'auto' | 'overflow' | 'manual';
  readonly tokensBefore: number;
  readonly tokensAfter: number;
}

export interface PreparedCall {
  /** The system array: family prompt, environment, instruction files, MCP instructions, skills. */
  readonly system: readonly string[];
  /** The conversation to keep as the session state (after a compaction, the checkpoint). */
  readonly state: readonly Message[];
  /** The messages to send for this call: `state` plus reminders and, on the last step, the max-steps prompt. */
  readonly request: readonly Message[];
  /** True on the last step the turn may take: the model must answer in text, so the request carries `toolChoice: 'none'`. */
  readonly lastStep: boolean;
  /** Set when this call compacted first. */
  readonly compaction?: CompactionRecord;
  /** Set when compaction was due but failed; the call still goes ahead with the uncompacted conversation. */
  readonly compactionFailure?: Extract<CompactOutcome, { status: 'failed' }>['error'];
}

export interface StrictSession {
  /** The system array; reads the instruction files each time, as upstream does at every step. */
  system(): Promise<readonly string[]>;
  /**
   * Everything that happens before a model call, in upstream's order: compact if the prompt reached the ceiling,
   * then apply reminders to the last user message, then append the max-steps prompt on the last step. `step` counts
   * the model calls of the current user turn from 1.
   */
  prepareCall(input: {
    readonly messages: readonly Message[];
    readonly step: number;
    /** The loop's own limit for this turn; used instead of `StrictConfig.maxSteps` when given. */
    readonly maxSteps?: number;
    readonly signal: AbortSignal;
  }): Promise<PreparedCall>;
  /** After a turn ends: clears the oldest tool outputs beyond the protected window. */
  afterTurn(messages: readonly Message[]): { readonly messages: readonly Message[]; readonly freed: number };
  /** The person's (or the model's) own compaction request. */
  compactNow(messages: readonly Message[], signal: AbortSignal): Promise<CompactOutcome>;
  /** The provider rejected the context as too long: compact with the overflow aim. */
  compactAfterOverflow(messages: readonly Message[], signal: AbortSignal): Promise<CompactOutcome>;
}

export const createStrictSession = (config: StrictConfig): StrictSession => {
  const agent = config.agent ?? 'build';
  // After a failed automatic compaction no further automatic attempt is made for the rest of that user turn (every step would
  // otherwise pay for a summary call that fails the same way). A step number that does not rise marks a new turn.
  // Backing off outlives an overflow `compactNow`/`compactAfterOverflow` too: it stays on until the next turn, and the
  // overflow path (which never reads it) still rescues a request the provider rejects.
  let backedOff = false;
  let lastStep = 0;

  const system = async (): Promise<readonly string[]> => {
    const files =
      config.instructionParts !== undefined
        ? await config.instructionParts()
        : config.instructions === undefined
          ? []
          : await instructionParts(config.instructions.fs, config.instructions.search);
    return systemParts({
      model: config.model,
      env: config.env,
      ...(config.references === undefined ? {} : { references: config.references }),
      instructions: files,
      ...(config.mcpInstructions === undefined ? {} : { mcpInstructions: config.mcpInstructions }),
      ...(config.skills === undefined ? {} : { skills: config.skills }),
    });
  };

  const run = async (
    messages: readonly Message[],
    trigger: 'auto' | 'overflow' | 'manual',
    signal: AbortSignal,
    known?: readonly string[],
  ): Promise<CompactOutcome> => {
    const parts = known ?? (await system());
    const text = parts.join('\n\n');
    return compact({
      messages,
      model: config.model,
      trigger,
      system: text,
      overhead: { system: Math.round(text.length / 4), tools: config.toolsTokens() },
      summarize: config.summarize,
      signal,
      newId: config.newId,
      agent,
      ...(config.autoCompact === undefined ? {} : { auto: config.autoCompact }),
      ...(config.compactAt === undefined ? {} : { compactAt: config.compactAt }),
    });
  };

  return {
    system,
    async prepareCall({ messages, step, maxSteps, signal }) {
      const parts = await system();
      if (step <= lastStep) backedOff = false;
      lastStep = step;
      let state = messages;
      let compaction: CompactionRecord | undefined;
      let compactionFailure: PreparedCall['compactionFailure'];
      const outcome: CompactOutcome = backedOff ? { status: 'skipped' } : await run(state, 'auto', signal, parts);
      if (outcome.status === 'completed') {
        state = outcome.messages;
        compaction = { trigger: outcome.trigger, tokensBefore: outcome.tokensBefore, tokensAfter: outcome.tokensAfter };
      } else if (outcome.status === 'failed') {
        compactionFailure = outcome.error;
        backedOff = true;
      }
      const reminded = applyReminders({ messages: state, agent, planMode: config.planMode ?? { kind: 'classic' } });
      const final = isLastStep(step, maxSteps ?? config.maxSteps);
      const request = withMaxSteps(reminded, final, config.newId());
      return {
        system: parts,
        state,
        request,
        lastStep: final,
        ...(compaction === undefined ? {} : { compaction }),
        ...(compactionFailure === undefined ? {} : { compactionFailure }),
      };
    },
    afterTurn(messages) {
      const pruned = prune(messages, config.now());
      return { messages: pruned.messages, freed: pruned.freed };
    },
    compactNow: (messages, signal) => run(messages, 'manual', signal),
    compactAfterOverflow: (messages, signal) => run(messages, 'overflow', signal),
  };
};
