import cli from '../../../cli/index.ts';
import { GLOBAL_LESSONS_DOCUMENT } from '../../../contract/index.ts';
import type {
  EvidenceView,
  LessonsApplyPreview,
  LessonsConfig,
  LessonsPatchResponse,
  LessonsScanEstimate,
  LessonsScanProgress,
  LessonsStatus,
  ProposalView,
  RunManifest,
} from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';

function evidence(overrides: Partial<EvidenceView> = {}): EvidenceView {
  return {
    observationId: 'obs-1',
    ferretId: 'ms8kkfyd-95b7037e',
    repo: 'ferretry',
    at: '2026-07-20T09:00:00.000Z',
    quote: 'never run bun install at the repository root',
    source: 'human',
    kind: 'correction',
    ...overrides,
  };
}

export function proposal(id: string, overrides: Partial<ProposalView> = {}): ProposalView {
  return {
    id,
    category: 'global',
    state: 'pending',
    title: 'install from the package directory',
    ruleText: 'Run bun install inside the target package, never at the repository root.',
    target: { kind: 'global-agent-guidance', path: 'guidance.md' },
    observationIds: ['obs-1'],
    occurrences: 3,
    crossRepoCount: 2,
    firstSeen: '2026-07-10T09:00:00.000Z',
    lastSeen: '2026-07-20T09:00:00.000Z',
    identity: 'install-from-package-dir',
    history: [{ at: '2026-07-10T09:00:00.000Z', event: 'created', by: 'miner' }],
    source: 'passive',
    count: 3,
    evidence: [evidence()],
    ...overrides,
  };
}

function runManifest(overrides: Partial<RunManifest> = {}): RunManifest {
  return {
    runId: 'run-7',
    startedAt: '2026-07-31T09:00:00.000Z',
    finishedAt: '2026-07-31T09:04:00.000Z',
    ferretsScanned: 12,
    ferretsWithSignal: 4,
    minerFerrets: ['miner-1'],
    observationsProposed: 9,
    observationsVerified: 7,
    rejectedQuotes: 2,
    malformedFiles: 0,
    proposalsCreated: 2,
    proposalsStrengthened: 1,
    proposalsSuppressedByTombstone: 0,
    perHarness: { 'claude-code': 3, codex: 1 },
    ...overrides,
  };
}

function learningStatus(overrides: Partial<LessonsStatus> = {}): LessonsStatus {
  return {
    enabled: true,
    intervalMinutes: 60,
    watermarkAt: '2026-07-31T08:00:00.000Z',
    lastRunAt: '2026-07-31T09:04:00.000Z',
    pending: { total: 3, strong: 1, weak: 2 },
    totals: { observations: 40, proposals: 6, tombstones: 1 },
    running: false,
    passiveDefault: true,
    ...overrides,
  };
}

function learningConfig(overrides: Partial<LessonsConfig> = {}): LessonsConfig {
  return {
    enabled: true,
    agent: 'miner',
    intervalMinutes: 60,
    batchSize: 20,
    maxMinersPerRun: 2,
    maxFerretsPerRun: 30,
    minSpawnGapMinutes: 15,
    passiveDefault: true,
    ...overrides,
  };
}

export function patchResponse(overrides: Partial<LessonsPatchResponse> = {}): LessonsPatchResponse {
  return { path: 'guidance.md', contents: '- install from the package directory\n', ...overrides };
}

export function applyPreview(overrides: Partial<LessonsApplyPreview> = {}): LessonsApplyPreview {
  return {
    proposalId: 'p1',
    category: 'global',
    path: 'guidance.md',
    exists: true,
    etag: 'etag-1',
    diff: '+ install from the package directory',
    capability: 'fleet',
    notes: [],
    ...overrides,
  };
}

export function scanEstimate(overrides: Partial<LessonsScanEstimate> = {}): LessonsScanEstimate {
  return {
    ferrets: 4,
    ferretIds: ['s1', 's2', 's3', 's4'],
    skipped: 1,
    tokens: 12_000,
    usd: 0.42,
    beyondLimit: 0,
    miners: 1,
    agent: 'miner',
    ...overrides,
  };
}

function scanProgress(overrides: Partial<LessonsScanProgress> = {}): LessonsScanProgress {
  return {
    runId: 'scan-1',
    state: 'running',
    total: 4,
    done: 0,
    startedAt: '2026-07-31T09:00:00.000Z',
    added: 0,
    merged: 0,
    ...overrides,
  };
}

/** What the daemon answers each route, unless a test says otherwise. */
const ANSWERS: Readonly<Record<string, unknown>> = {
  'GET /v1/lessons/proposals': [proposal('p1')],
  'POST /v1/lessons/proposals/:id': proposal('p1', { state: 'accepted' }),
  'GET /v1/lessons/proposals/:id/apply-preview': applyPreview(),
  'POST /v1/lessons/proposals/:id/apply': proposal('p1', { state: 'applied' }),
  'GET /v1/lessons/proposals/:id/patch': patchResponse(),
  'GET /v1/lessons/config': learningConfig(),
  'GET /v1/lessons/status': learningStatus(),
  'POST /v1/lessons/run': runManifest(),
  'POST /v1/lessons/scan/estimate': scanEstimate(),
  'POST /v1/lessons/scan': scanProgress(),
  'POST /v1/lessons/suggest': { summary: 'Filed a new Global lesson for the owner to review.', outcome: 'filed' },
  'GET /v1/lessons/global': {
    name: GLOBAL_LESSONS_DOCUMENT,
    text: '## Lessons\n\n- Use bun, not Python.\n- Run commands through direnv exec.\n',
    etag: 'etag-1',
    notes: [],
  },
  'PUT /v1/lessons/global': { name: GLOBAL_LESSONS_DOCUMENT, text: '', etag: 'etag-2', notes: [] },
};

interface Asked {
  readonly route: string;
  readonly init: { readonly params?: unknown; readonly body?: unknown; readonly query?: unknown };
}

/** Runs one verb of the real CLI half over a scripted daemon: what it asked, printed and exited with. */
export async function run(
  verb: string,
  args: readonly string[] = [],
  options: Readonly<Record<string, string | boolean>> = {},
  answers: Readonly<Record<string, unknown>> = {},
) {
  const calls: Asked[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const call = async (route: string, init: Asked['init'] = {}) => {
    calls.push({ route, init });
    const answer = answers[route] ?? ANSWERS[route];
    if (answer === undefined) throw new Error(`unscripted ${route}`);
    return answer;
  };
  if (cli.build === undefined) throw new Error('the CLI half has no builder');
  const half = cli.build({
    manifest,
    client: { call } as never,
    io: { out: text => out.push(text), err: text => err.push(text), isTty: false },
  });
  const handler = (half.verbs as Record<string, (invocation: unknown) => Promise<number>>)[verb];
  if (handler === undefined) throw new Error(`no verb ${verb}`);
  const code = await handler({ args, options });
  return { code, calls, out: out.join(''), err: err.join('') };
}
