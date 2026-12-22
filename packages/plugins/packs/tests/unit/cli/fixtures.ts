import type { Instant } from '@ferretry/std';
import {
  DEFAULT_PACK_CONFIG,
  type PackCleanUpJobResult,
  type PackCleanUpStart,
  type PackCleanUpSuggestion,
  type PackInventory,
  type PackModelOption,
  type PackRecommendation,
  type PackRoutingWriteResult,
  type PackView,
} from '../../../contract/index.ts';
import type { IPackIo } from '../../../cli/lib/controller.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { PacksEndpoints } from '../../../contract/endpoints.ts';

/** A literal instant, branded the way the contract's schemas brand one. */
export const at = (iso: string): Instant => iso as Instant;

export const PROMPT = 'Plan and review on claude-opus-5-5 at max; chores on claude-haiku-5-5 low.';

export const option = (overrides: Partial<PackModelOption> = {}): PackModelOption => ({
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  modelLabel: 'Haiku 5.5',
  harness: 'claude-code',
  tier: 'fast',
  efforts: ['low'],
  runtime: 'claude-work',
  runtimes: 1,
  ready: true,
  quota: { state: 'plenty', windows: [], summary: '5h 2% · week 46%' },
  named: 2,
  effort: 'low',
  command: 'fy new --runtime claude-work --model claude-haiku-5-5 --effort low "<brief>"',
  ...overrides,
});

export const recommendation = (overrides: Partial<PackRecommendation> = {}): PackRecommendation => ({
  routing: { text: PROMPT, source: 'file' },
  available: [option()],
  next: 'fy new --runtime claude-work --model claude-haiku-5-5 --effort low "<brief>"',
  ...overrides,
});

export const packView = (overrides: Partial<PackView> = {}): PackView => ({
  config: DEFAULT_PACK_CONFIG,
  routing: { text: PROMPT, source: 'file' },
  models: [],
  available: [option()],
  cleanUp: { available: true, runtimes: ['claude-work'] },
  ...overrides,
});

export class CapturingPackIo implements IPackIo {
  readonly out: string[] = [];
  readonly err: string[] = [];
  readonly reported: string[] = [];
  exitCode: number | undefined;

  constructor(private readonly terminal = false) {}

  success(message: string): void {
    this.out.push(message);
  }

  report(message: string): void {
    this.reported.push(message);
  }

  interactive(): boolean {
    return this.terminal;
  }

  error(message: string): void {
    this.err.push(message);
  }

  setExitCode(code: number): void {
    this.exitCode = code;
  }
}

export const INVENTORY: PackInventory = {
  at: at('2026-10-22T12:00:00.000Z'),
  models: [
    {
      provider: 'anthropic',
      harness: 'claude-code',
      id: 'claude-opus-5-5',
      label: 'Claude Opus 5.5',
      tier: 'best',
      context: 200000,
      efforts: ['max'],
      runtimes: [{ name: 'claude-work', ready: true }],
    },
    {
      provider: 'openai',
      harness: 'codex',
      id: 'gpt-6-astra',
      label: 'GPT-6 Astra',
      tier: 'best',
      efforts: [],
      runtimes: [{ name: 'codex-off', ready: false }],
    },
    {
      provider: 'zai',
      harness: 'claude-code',
      id: 'glm-5',
      label: 'GLM 5',
      tier: 'fast',
      efforts: [],
      runtimes: [],
    },
  ],
  runtimes: [
    {
      name: 'claude-work',
      harness: 'claude-code',
      provider: 'anthropic',
      login: 'claude-work',
      ready: true,
      quota: { state: 'plenty', windows: [], summary: '5h 2% · wk 46%' },
      models: ['claude-opus-5-5', 'claude-haiku-5-5'],
    },
    {
      name: 'codex-off',
      harness: 'codex',
      login: 'codex-off',
      ready: false,
      refusal: { code: 'not_logged_in', message: 'codex-off needs signing in.' },
      quota: { state: 'unknown', windows: [], summary: 'not measured' },
      models: [],
    },
  ],
  routing: { text: PROMPT, source: 'default' },
};

export const SUGGESTION: PackCleanUpSuggestion = {
  suggested: { by: 'claude-opus-5-5', via: 'claude-work', at: at('2026-10-22T12:05:00.000Z') },
  before: 'Use opus for plans. Use glm for chores.',
  after: 'Use claude-opus-5-5 for plans. Use claude-haiku-5-5 for chores.',
  notes: [
    { kind: 'absent_model', message: 'glm-5 is not run by any runtime here', model: 'glm-5' },
    { kind: 'suggestion', message: 'Add a Codex login for a second family.' },
  ],
};

export const JOB = {
  id: 'run-1',
  ferret: 's9',
  name: 'gonzalo',
  runtime: 'claude-work',
  startedAt: at('2026-10-22T12:00:00.000Z'),
  status: 'running',
} as const;

export class FakePackClient implements Pick<PluginClient, 'call'> {
  readonly recommendCalls: Array<{ readonly task?: string }> = [];
  readonly cleanUpCalls: Array<import('../../../contract/index.ts').PackCleanUpRequest> = [];
  readonly acceptCalls: Array<import('../../../contract/index.ts').PackRoutingAcceptRequest> = [];
  readonly jobCalls: string[] = [];
  undoCalls = 0;
  /** What `cleanUp` answers. */
  started: PackCleanUpStart = { outcome: 'started', job: JOB };
  /** What each look at a run answers, in turn; the last repeats. */
  runs: PackCleanUpJobResult[] = [{ job: { ...JOB, status: 'suggested' }, suggestion: SUGGESTION }];
  written: PackRoutingWriteResult = { outcome: 'applied', message: 'Accepted.' };

  constructor(
    private readonly recommended: PackRecommendation = recommendation(),
    private readonly viewed: PackView = packView(),
  ) {}

  async call<Answer = unknown>(route: string, init?: Parameters<PluginClient['call']>[1]): Promise<Answer> {
    let answer: unknown;
    switch (route) {
      case PacksEndpoints.view.key:
        answer = this.viewed;
        break;
      case PacksEndpoints.recommend.key:
        this.recommendCalls.push(init?.body as (typeof this.recommendCalls)[number]);
        answer = this.recommended;
        break;
      case PacksEndpoints.inventory.key:
        answer = INVENTORY;
        break;
      case PacksEndpoints.cleanUp.key:
        this.cleanUpCalls.push(init?.body as (typeof this.cleanUpCalls)[number]);
        answer = this.started;
        break;
      case PacksEndpoints.job.key:
        this.jobCalls.push(init?.params?.jobId ?? '');
        answer = this.runs.length > 1 ? this.runs.shift() : this.runs[0];
        break;
      case PacksEndpoints.accept.key:
        this.acceptCalls.push(init?.body as (typeof this.acceptCalls)[number]);
        answer = this.written;
        break;
      case PacksEndpoints.undo.key:
        this.undoCalls += 1;
        answer = { outcome: 'nothing', message: 'There is no accepted clean-up to undo.' };
        break;
      default:
        throw new Error(`unexpected Pack route ${route}`);
    }
    return answer as Answer;
  }
}
