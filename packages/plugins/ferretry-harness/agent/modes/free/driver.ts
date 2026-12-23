// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (Agent: run_turn, call recovery, flush_notes, status_line, submit) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript; the loop is the agent core's (one loop, one provider interface), so this is only the part that is free mode's: what the model sees each call, its one tool and how its edits to transcript.json are taken up.
import { userInfo } from 'node:os';
import { join } from 'node:path';
import PROMPT from './prompt.md' with { type: 'text' };
import {
  HOME_LAYOUT,
  type AfterTurnInput,
  type CompactedHistory,
  type ModeDeps,
  type ModeDriver,
  type ModelMessage,
  type PrepareCallInput,
  type SessionTotals,
  type PreparedCall,
  type ProviderError,
  type SessionEnv,
  type ToolHost,
  type ToolOutcome,
  type ToolSpec,
} from '../../../contract/index.ts';
import { createMasker, type Masker } from '../../tools/mask.ts';
import { runBash } from './adapters/bash-runner.ts';
import { startMcpBridge, type McpBridge } from './adapters/mcp-bridge.ts';
import { readPlanVars } from './adapters/provider-plan.ts';
import {
  ensureLayout,
  outputPath,
  outputsDir,
  readAnchor,
  readLastGood,
  readRaw,
  stateDir,
  transcriptPath,
  writeAnchor,
  writeBackup,
  writeLastGood,
  writeTranscript,
  type SessionLayout,
} from './adapters/transcript-store.ts';
import { invalidArguments, parseBashArgs } from './lib/bash-args.ts';
import { formatBashResult, TOOL_OUTPUT_MAX_CHARS } from './lib/bash-result.ts';
import { bashToolSpec } from './lib/bash-spec.ts';
import { contextBlock, type ContextFacts } from './lib/context-block.ts';
import { emergencyCompact } from './lib/emergency-compaction.ts';
import { rejectsTranscriptEdit } from './lib/errors.ts';
import { mcpPortOf } from './lib/mcp-port.ts';
import { noteMessage, withPrefix } from './lib/messages.ts';
import { fillPrompt } from './lib/prompt.ts';
import { childEnvironment } from './lib/shell-env.ts';
import { statusLine, type Meter } from './lib/status-line.ts';
import {
  adoptEdit,
  afterSave,
  estimateTokens,
  freshTranscript,
  messageDigest,
  oversizeNote,
  parseTranscript,
  restoreLastGood,
  resumeTail,
  roughTokens,
  type TranscriptState,
  withNote,
} from './lib/transcript.ts';

/** The prompt text exactly as upstream ships it, placeholders unfilled. */
export const PROMPT_TEXT: string = PROMPT;

export interface FreeOptions {
  /** The environment a command starts from; the process's own when absent. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** A live record of values to mask besides `env`'s (the provider key, a renewed key); never handed to a command. */
  readonly maskEnv?: Readonly<Record<string, string | undefined>>;
  /** Names of variables that must not reach a command, besides the ones the provider plan names. */
  readonly secretVars?: readonly string[];
  /** The account commands run as, for the tool's description. */
  readonly user?: string;
  readonly bashTimeoutS?: number;
  readonly toolOutputMaxChars?: number;
  readonly statusLine?: boolean;
  readonly shell?: string;
}

const layoutOf = (env: SessionEnv): SessionLayout => ({ dir: join(env.home, HOME_LAYOUT.sessions, env.sessionId) });

export class FreeDriver implements ModeDriver {
  private readonly layout: SessionLayout;
  private readonly startedAt: number;
  private state: TranscriptState = freshTranscript([]);
  private started = false;
  /** What the last call sent: the history the loop now holds (plus what it appended since). */
  private sent: readonly ModelMessage[] = [];
  /** What the loop appended after the last history this mode returned, as of the last call (a refused edit keeps it). */
  private lastTail: readonly ModelMessage[] = [];
  /** The last call failed: the next `prepareCall` is a retry, not the next step. */
  private failed = false;
  /** A history to send instead of the loop's (after a restore). */
  private forced: readonly ModelMessage[] | null = null;
  private overflowCompacted = false;
  private turn = 0;
  private callIndex = 0;
  private callTurn = 0;
  private lastContext = 0;
  private pendingLine: { readonly text: string; readonly sig: string } | null = null;
  private lastSig = '';
  private host: ToolHost | null = null;
  private bridge: McpBridge | null = null;
  private secretNames: readonly string[] | null = null;
  private masker: Masker | null = null;
  /** The size of the `transcript.json` this mode last wrote: a file over the load limit of exactly that size is its own. */
  private writtenBytes = -1;
  private readonly life = new AbortController();

  constructor(
    private readonly deps: ModeDeps,
    private readonly options: FreeOptions = {},
  ) {
    this.layout = layoutOf(deps.env);
    this.startedAt = deps.now();
    ensureLayout(this.layout);
  }

  async system(env: SessionEnv): Promise<string> {
    return fillPrompt(PROMPT, transcriptPath(layoutOf(env)));
  }

  /** The one tool. */
  tools(host: ToolHost): ToolHost {
    this.host = host;
    const user = this.options.user ?? userInfo().username ?? 'the user';
    return {
      list: (): readonly ToolSpec[] => [bashToolSpec(user)],
      call: (name, input, signal) => this.callTool(name, input, signal),
    };
  }

  async prepareCall(input: PrepareCallInput): Promise<PreparedCall> {
    this.turn = input.turn;
    if (input.turn !== this.callTurn) {
      this.callTurn = input.turn;
      this.callIndex = 0;
    }
    if (input.contextTokens !== undefined) this.lastContext = input.contextTokens;
    if (this.started && !this.failed) {
      // The call before this one was accepted: what it carried is now the last good history.
      this.overflowCompacted = false;
      writeLastGood(this.layout, this.sent);
      this.state = { ...this.state, editedPending: false };
    }
    this.failed = false;
    const messages = !this.started ? await this.begin(input.messages) : this.adopt(input.messages);
    this.started = true;
    return { messages: this.finish(messages, input) };
  }

  /** The status line is appended before the next call, from the counts the loop passes then; here it is made while the turn's elapsed time is known. */
  async afterTurn(input: AfterTurnInput): Promise<void> {
    if (this.options.statusLine === false) return;
    this.pendingLine = { text: statusLine(this.meter(input, input.elapsedMs)), sig: sigOf(input.totals) };
  }

  async compactNow(_signal: AbortSignal): Promise<CompactedHistory | undefined> {
    if (this.overflowCompacted || this.sent.length === 0) return undefined;
    const backup = writeBackup(this.layout, this.turn, this.sent);
    const compacted = emergencyCompact(this.sent, outputsDir(this.layout), backup);
    if (!compacted) return undefined;
    const before = this.lastContext > 0 ? this.lastContext : roughTokens(this.sent);
    const after =
      (this.lastContext > 0 ? estimateTokens(this.lastContext, this.sent, compacted.items) : null) ??
      roughTokens(compacted.items);
    this.overflowCompacted = true;
    this.failed = true;
    this.sent = compacted.items;
    this.write(compacted.items, false);
    return {
      messages: compacted.items,
      compaction: { trigger: 'overflow', tokensBefore: before, tokensAfter: after },
    };
  }

  async onProviderError(error: ProviderError): Promise<'retry' | 'fail'> {
    if (error.kind !== 'bad-request') return 'fail';
    const lastGood = readLastGood(this.layout);
    if (!this.state.editedPending || !lastGood || !rejectsTranscriptEdit(error.options.status, error.sentence))
      return 'fail';
    const status = error.options.status;
    const restored = restoreLastGood(
      this.state,
      [...lastGood, ...this.lastTail],
      status === undefined ? 'bad request' : `HTTP ${status}`,
      error.sentence,
    );
    const items = [...restored.items, noteMessage(restored.notes.join('\n'))];
    this.forced = items;
    this.sent = items;
    this.failed = true;
    this.write(items, false);
    this.state = { ...this.state, editedPending: false, notes: [] };
    return 'retry';
  }

  close(): void {
    this.life.abort();
    this.bridge?.close();
    this.bridge = null;
  }

  // ---- inside ------------------------------------------------------------------------------------------------------ //
  /** The first call of this process: a new session gets the `<context>` block; a resumed one reads its file. */
  private async begin(loop: readonly ModelMessage[]): Promise<readonly ModelMessage[]> {
    const file = readRaw(this.layout);
    if (file.kind === 'big') this.state = withNote(this.state, oversizeNote(file.bytes));
    const parsed = file.kind === 'raw' ? parseTranscript(file.raw) : null;
    if (parsed?.ok && parsed.items.length > 0) return [...parsed.items, ...resumeTail(loop, readAnchor(this.layout))];
    const first = loop[0];
    if (!first) return loop;
    return [withPrefix(first, contextBlock(await this.facts())), ...loop.slice(1)];
  }

  /** Take up an edited `transcript.json` over what the loop holds; what the loop appended since the last write is kept after it. */
  private adopt(loop: readonly ModelMessage[]): readonly ModelMessage[] {
    const forced = this.forced;
    if (forced) {
      this.forced = null;
      this.lastTail = [];
      this.state = { ...this.state, items: forced, savedLen: forced.length };
      return forced;
    }
    this.lastTail = loop.slice(this.state.savedLen);
    const file = readRaw(this.layout);
    const held = { ...this.state, items: loop };
    if (file.kind === 'big') {
      this.state = file.bytes === this.writtenBytes ? held : withNote(held, oversizeNote(file.bytes));
    } else {
      this.state = file.kind === 'missing' ? held : adoptEdit(held, file.raw).state;
    }
    return this.state.items;
  }

  /** Notes and the status line join the history as one user message, then the file is written. */
  private finish(messages: readonly ModelMessage[], input: PrepareCallInput): readonly ModelMessage[] {
    const lines = [...this.state.notes];
    const line = this.statusFor(input);
    if (line) lines.push(line);
    const items = lines.length > 0 ? [...messages, noteMessage(lines.join('\n'))] : messages;
    this.state = { ...this.state, items, notes: [] };
    this.sent = items;
    // What is handed back is what the loop journals (the `<context>` block, a note and all), so its last message is the one a
    // rebuilt history can be matched on; the message as it came in may be in no journal. Before the file: a kill between the two
    // may then miss a step in the file, never hold it twice.
    const anchor = items.at(-1);
    if (anchor) writeAnchor(this.layout, messageDigest(anchor));
    this.write(items, false);
    return items;
  }

  private statusFor(input: PrepareCallInput): string | null {
    if (this.options.statusLine === false) return null;
    const sig = sigOf(input.totals);
    const pending = this.pendingLine;
    this.pendingLine = null;
    const line =
      pending ??
      (input.contextTokens !== undefined && sig !== this.lastSig
        ? { text: statusLine(this.meter(input, this.deps.now() - this.startedAt)), sig }
        : null);
    if (!line || line.sig === this.lastSig) return null;
    this.lastSig = line.sig;
    return line.text;
  }

  private meter(input: { turn: number; contextTokens?: number; totals: SessionTotals }, elapsedMs: number): Meter {
    return {
      turn: input.turn,
      contextTokens: input.contextTokens ?? this.lastContext,
      contextWindow: this.deps.model.limit.context,
      inputTokens: input.totals.inputTokens,
      cachedTokens: input.totals.cachedInputTokens,
      outputTokens: input.totals.outputTokens,
      costUsd: input.totals.costUsd ?? null,
      elapsedMs,
    };
  }

  private write(items: readonly ModelMessage[], good: boolean): void {
    const raw = writeTranscript(this.layout, items, good);
    this.writtenBytes = Buffer.byteLength(raw);
    this.state = afterSave({ ...this.state, items }, raw);
  }

  private async facts(): Promise<ContextFacts> {
    const env = this.deps.env;
    const instructions = await this.deps.readInstructions();
    return {
      cwd: env.cwd,
      os: env.platform,
      shell: this.options.shell ?? 'bash',
      date: env.date,
      gitRoot: env.git?.root ?? null,
      files: instructions.map(f => ({
        kind: f.scope === 'user' ? ('user_instructions' as const) : ('project_instructions' as const),
        path: f.path,
        text: f.text,
      })),
      skills: env.skills,
      mcpServers: this.host ? mcpPortOf(this.host).servers() : [],
    };
  }

  private ensureBridge(): void {
    if (this.bridge || !this.host) return;
    const port = mcpPortOf(this.host);
    if (port.servers().length === 0) return;
    this.bridge = startMcpBridge(stateDir(this.layout), port, this.life.signal, this.mask());
  }

  private async callTool(name: string, input: unknown, signal: AbortSignal): Promise<ToolOutcome> {
    if (name !== 'bash') return { ok: false, text: `unknown tool ${name}` };
    const invalid = invalidArguments(name, input);
    if (invalid) return { ok: false, text: invalid };
    const bashTimeoutS = this.options.bashTimeoutS ?? 120;
    const args = parseBashArgs(input as Record<string, unknown>, bashTimeoutS);
    if (!args.ok) return { ok: false, text: args.message };
    this.callIndex += 1;
    this.ensureBridge();
    const outPath = outputPath(this.layout, this.turn, this.callIndex);
    let run: Awaited<ReturnType<typeof runBash>>;
    try {
      run = await runBash({
        command: args.command,
        cwd: this.deps.env.cwd,
        timeoutS: args.timeoutS,
        outputPath: outPath,
        env: childEnvironment(this.options.env ?? process.env, {
          remove: this.removedVars(),
          ...(this.bridge ? { pathPrefix: this.bridge.binDir } : {}),
          set: { FY_AGENT_SESSION: this.layout.dir },
        }),
        mask: this.mask(),
        signal,
        now: this.deps.now,
      });
    } catch (e) {
      return { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
    if (run.cancelled) return { ok: false, text: 'cancelled before the command finished' };
    return {
      ok: true,
      text: formatBashResult(
        {
          text: run.text,
          exitCode: run.exitCode,
          killed: run.killed,
          timeoutS: args.timeoutS,
          seconds: run.seconds,
          outputPath: outPath,
        },
        this.options.toolOutputMaxChars ?? TOOL_OUTPUT_MAX_CHARS,
      ),
    };
  }

  private removedVars(): readonly string[] {
    return [...(this.options.secretVars ?? []), ...this.providerVars()];
  }

  /** One masker for the session: every secret value in the agent's own environment, as strict mode's tools mask theirs. */
  private mask(): Masker {
    this.masker ??= createMasker({
      shellEnv: this.options.env ?? process.env,
      ...(this.options.maskEnv === undefined ? {} : { maskEnv: this.options.maskEnv }),
      secretEnvNames: this.removedVars(),
    });
    return this.masker;
  }

  private providerVars(): readonly string[] {
    this.secretNames ??= readPlanVars(this.deps.env.home);
    return this.secretNames;
  }
}

const sigOf = (t: SessionTotals): string => `${t.inputTokens}/${t.outputTokens}/${t.cachedInputTokens}`;
