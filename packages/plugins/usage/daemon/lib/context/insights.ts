import type { ContextInsight, ContextTurn } from '../../../contract/index.ts';
import type { RepeatsAnswer } from './repeats.ts';
import type { ContextFixedLoad } from '../../../contract/index.ts';

const MISS_REASON_WORDS = {
  'ttl-gap': 'a pause longer than the cache lives',
  'settings-change': 'settings changed',
  'model-switch': 'the model changed',
} as const;

/** Savings smaller than this (tokens) are not worth an insight. */
export const MIN_REPEAT_SAVINGS = 2_000;
export const MIN_MISS_SAVINGS = 10_000;
/** The turns an insight names as evidence, and the servers or skills it names. */
const EVIDENCE_SHOWN = 8;
const NAMES_SHOWN = 6;

/** The cache-miss reasons a person can change: a first call and a compaction are the cost of working. */
const AVOIDABLE_MISSES = ['ttl-gap', 'settings-change', 'model-switch'] as const;

const RULES = {
  'ttl-gap':
    'Keep a long task moving: avoid pausing more than 5 minutes between model requests, because the prompt cache expires and the whole context is billed again.',
  'settings-change':
    'Do not change the model, effort or tools in the middle of a long task: a change discards the prompt cache and bills the whole context again.',
  'model-switch':
    'Stay on one model for a task: switching models mid-task discards the prompt cache and bills the whole context again.',
} as const;

const list = (names: readonly string[]): string =>
  names.length <= NAMES_SHOWN
    ? names.join(', ')
    : `${names.slice(0, NAMES_SHOWN).join(', ')} and ${String(names.length - NAMES_SHOWN)} more`;

function repeatInsight(answer: RepeatsAnswer): ContextInsight[] {
  if (answer.avoidable < MIN_REPEAT_SAVINGS) return [];
  return [
    {
      id: 'repeat-read',
      kind: 'repeat-read',
      title: `${String(answer.repeatsTotal)} ${answer.repeatsTotal === 1 ? 'read was' : 'reads were'} repeated in the same context`,
      detail: `A read that repeats while the earlier one is still in the context adds the same result twice. ${answer.repeats
        .slice(0, 3)
        .map(repeat => `${repeat.label} ×${String(repeat.times)}`)
        .join(', ')}.`,
      savings: { tokens: answer.avoidable, estimated: true },
      // The reads that earned the figure, not the rows that merely added the most.
      evidence: answer.earned.slice(0, EVIDENCE_SHOWN),
      evidenceTotal: answer.earnedTotal,
      rule: 'Read a file, a URL or a command output once per task and keep what you need from it; do not read it again unless it changed.',
    },
  ];
}

function missInsights(turns: readonly ContextTurn[], total: number): ContextInsight[] {
  const out: ContextInsight[] = [];
  for (const reason of AVOIDABLE_MISSES) {
    const hit = turns
      .filter(turn => turn.miss?.reason === reason)
      .sort((a, b) => (b.miss?.tokens ?? 0) - (a.miss?.tokens ?? 0) || a.n - b.n);
    const tokens = hit.reduce((sum, turn) => sum + (turn.miss?.tokens ?? 0), 0);
    if (tokens < MIN_MISS_SAVINGS) continue;
    out.push({
      id: `cache-miss:${reason}`,
      kind: 'cache-miss',
      title: `Cache missed ${String(hit.length)} ${hit.length === 1 ? 'time' : 'times'}: ${MISS_REASON_WORDS[reason]}`,
      detail: `${String(tokens)} tokens of input were written to the cache again instead of read from it${
        total > turns.length ? `, counting only the newest ${String(turns.length)} of ${String(total)} turns` : ''
      }.`,
      savings: { tokens, estimated: false },
      evidence: hit.slice(0, EVIDENCE_SHOWN).map(turn => ({
        ferret: turn.ferret,
        turn: turn.n,
        detail: (turn.miss?.detail ?? MISS_REASON_WORDS[reason]).slice(0, 300),
        tokens: { tokens: turn.miss?.tokens ?? 0, estimated: false },
      })),
      evidenceTotal: hit.length,
      rule: RULES[reason],
    });
  }
  return out;
}

function idleInsight(
  fixed: ContextFixedLoad,
  kind: 'mcp' | 'skill',
  rule: (names: string) => string,
): ContextInsight[] {
  const names = fixed.rows.filter(row => row.kind === kind && row.use === 'never-used').map(row => row.name);
  if (names.length === 0) return [];
  const which = kind === 'mcp' ? 'MCP server' : 'skill';
  return [
    {
      id: `unused-${kind}`,
      kind: kind === 'mcp' ? 'unused-mcp' : 'unused-skill',
      title: `${String(names.length)} ${which}${names.length === 1 ? '' : 's'} loaded, never ${kind === 'mcp' ? 'called' : 'used'}`,
      detail: `${list(names)}: loaded at launch and ${kind === 'mcp' ? 'not called once' : 'not loaded once'} by this ferret. ${
        kind === 'mcp' ? 'Their tool definitions ride in every request.' : 'Each is listed in every request.'
      } The size is not known: it is part of the harness's own prompt, which no launch records.`,
      savings: null,
      evidence: [],
      evidenceTotal: 0,
      rule: rule(list(names)),
    },
  ];
}

/**
 * WHAT TO CHANGE, ranked by what it would save. Every insight comes from a measured count or an exact match (a file's whole
 * path, a call that never happened), never from a guess about wording. Sized savings come first, largest first; one whose size
 * is not known (a server loaded and never called) follows, and says so. Each carries the turns that show it and a sentence
 * for a lesson the person may edit and file; nothing here files anything. Pure.
 */
export function insightsOf(input: {
  readonly turns: readonly ContextTurn[];
  readonly turnsTotal: number;
  readonly repeats: RepeatsAnswer;
  readonly fixedLoad: ContextFixedLoad;
}): readonly ContextInsight[] {
  const sized = [...repeatInsight(input.repeats), ...missInsights(input.turns, input.turnsTotal)].sort(
    (a, b) => (b.savings?.tokens ?? 0) - (a.savings?.tokens ?? 0) || a.id.localeCompare(b.id),
  );
  return [
    ...sized,
    ...idleInsight(
      input.fixedLoad,
      'mcp',
      names => `Do not load the ${names} MCP server(s) for work that does not call them.`,
    ),
    ...idleInsight(
      input.fixedLoad,
      'skill',
      names => `Do not load the ${names} skill(s) for work that does not use them.`,
    ),
  ];
}
