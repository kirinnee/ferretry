import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AfterTurnInput,
  InstructionFile,
  ModeDeps,
  ModeDriver,
  ModelMessage,
  PrepareCallInput,
  SessionEnv,
  SessionTotals,
  ToolHost,
  ToolSpec,
} from '../../../contract/index.ts';
import { freeMode, type FreeOptions } from '../../../agent/modes/free/index.ts';
import { scratch } from './tmp.ts';

export const never = new AbortController().signal;

export interface Rig {
  readonly root: string;
  readonly env: SessionEnv;
  readonly sessionDir: string;
  readonly clock: { t: number };
  readonly driver: ModeDriver & { close(): void };
  readonly deps: ModeDeps;
}

export interface RigOptions {
  readonly files?: readonly InstructionFile[];
  readonly skills?: SessionEnv['skills'];
  readonly options?: FreeOptions;
  readonly root?: string;
  readonly env?: Partial<SessionEnv>;
}

export function rig(o: RigOptions = {}): Rig {
  const root = o.root ?? scratch();
  const clock = { t: 1_000_000 };
  const env: SessionEnv = {
    sessionId: 's1',
    mode: 'free',
    cwd: join(root, 'work'),
    home: join(root, 'home'),
    model: 'm',
    platform: 'Linux 7.0 (x64)',
    date: '2026-12-08',
    git: { root: join(root, 'work') },
    skills: o.skills ?? [],
    readableRoots: [],
    ...o.env,
  };
  mkdirSync(env.cwd, { recursive: true });
  const deps: ModeDeps = {
    env,
    model: { apiId: 'm', providerId: 'p', limit: { context: 200_000 } },
    summarize: async () => {
      throw new Error('free mode never summarizes');
    },
    readInstructions: async () => o.files ?? [],
    now: () => clock.t,
    shellEnv: {},
    secretVars: [],
  };
  const driver = freeMode(deps, {
    env: { PATH: process.env.PATH, HOME: root, ANTHROPIC_AUTH_TOKEN: 'sk-SECRET-VALUE', FY_TOKEN: 'owner-token' },
    secretVars: ['ANTHROPIC_AUTH_TOKEN'],
    ...o.options,
  }) as Rig['driver'];
  return { root, env, sessionDir: join(env.home, 'sessions', env.sessionId), clock, driver, deps };
}

const ZERO: SessionTotals = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };

/** A stand-in for the agent core's loop: it holds the history, appends what the model and the tools produce, and replaces its history with what `prepareCall` returns. */
export class Loop {
  messages: ModelMessage[] = [];
  turn = 0;
  step = 0;
  contextTokens: number | undefined;
  totals: SessionTotals = ZERO;

  constructor(readonly r: Rig) {}

  /** The person's prompt starts a turn. */
  prompt(text: string): void {
    this.turn += 1;
    this.step = 0;
    this.messages.push({ role: 'user', content: text });
  }

  async prepare(): Promise<readonly ModelMessage[]> {
    this.step += 1;
    const input: PrepareCallInput = {
      messages: this.messages,
      step: this.step,
      maxSteps: 1000,
      signal: never,
      turn: this.turn,
      ...(this.contextTokens === undefined ? {} : { contextTokens: this.contextTokens }),
      totals: this.totals,
    };
    const prepared = await this.r.driver.prepareCall(input);
    this.messages = [...prepared.messages];
    return this.messages;
  }

  /** The provider accepted the call: its answer and its usage. */
  answer(
    parts: Extract<ModelMessage, { role: 'assistant' }>['parts'],
    usage = { input: 1000, output: 50, cached: 400, cost: 0.01 },
  ): void {
    this.messages.push({ role: 'assistant', parts });
    this.contextTokens = usage.input;
    this.totals = {
      inputTokens: this.totals.inputTokens + usage.input,
      outputTokens: this.totals.outputTokens + usage.output,
      cachedInputTokens: this.totals.cachedInputTokens + usage.cached,
      ...(usage.cost === undefined ? {} : { costUsd: (this.totals.costUsd ?? 0) + usage.cost }),
    };
  }

  result(callId: string, text: string): void {
    this.messages.push({ role: 'tool', callId, text });
  }

  async endTurn(elapsedMs = 60_000): Promise<void> {
    const input: AfterTurnInput = {
      turn: this.turn,
      ...(this.contextTokens === undefined ? {} : { contextTokens: this.contextTokens }),
      totals: this.totals,
      elapsedMs,
    };
    await this.r.driver.afterTurn?.(input);
  }
}

export const bashCall = (
  id: string,
  command: string,
  description = 'Run it',
): Extract<ModelMessage, { role: 'assistant' }>['parts'] => [
  { type: 'tool-call', id, name: 'bash', input: { command, description } },
];

export const spec = (name: string, description = `d ${name}`): ToolSpec => ({
  name,
  description,
  input: { type: 'object' },
  kind: 'other',
});

export const emptyHost: ToolHost = { list: () => [], call: async () => ({ ok: false, text: 'none' }) };
