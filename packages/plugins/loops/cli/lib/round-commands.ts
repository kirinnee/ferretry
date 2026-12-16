import type { PluginClient, TerminalIo, VerbHandler, VerbInvocation } from '@ferretry/kernel/manifest';
import {
  EVIDENCE_KINDS,
  FindingsAnswerSchema,
  FindingsRequestSchema,
  type FindingSubmission,
  RoundsAnswerSchema,
  VerdictAnswerSchema,
} from '../../contract/index.ts';
import { renderFindings, renderRound, renderVerdict } from './round-render.ts';

const OK = 0;
const USAGE = 2;

type RoundVerb = 'round show' | 'round finding' | 'round verdict';

const textOf = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[value.length - 1] as string | undefined;
  return undefined;
};
const listOf = (invocation: VerbInvocation, name: string): readonly string[] => {
  const value = invocation.options[name];
  return typeof value === 'string' ? [value] : Array.isArray(value) ? [...(value as readonly string[])] : [];
};
const has = (invocation: VerbInvocation, name: string): boolean => invocation.options[name] === true;

/** `src/a.ts:40` is a file and a line; a name with no `:<digits>` ending is a file alone. */
const placeOf = (at: string): { file: string; line?: number } => {
  const match = /^(.+):([1-9][0-9]*)$/u.exec(at);
  return match === null ? { file: at } : { file: match[1] as string, line: Number(match[2]) };
};

/** `test:the name` is a piece of evidence of kind `test`. The detail may hold colons. */
const evidenceOf = (pair: string): { kind: string; detail: string } | undefined => {
  const at = pair.indexOf(':');
  const kind = pair.slice(0, at);
  return at < 1 || !(EVIDENCE_KINDS as readonly string[]).includes(kind)
    ? undefined
    : { kind, detail: pair.slice(at + 1) };
};

/** The findings a person named, from flags or from `--json`, or the sentence that says what is wrong with how they asked. */
const findingsOf = (invocation: VerbInvocation): { findings: readonly FindingSubmission[] } | string => {
  const json = textOf(invocation, 'json');
  if (json !== undefined) {
    let raw: unknown;
    try {
      raw = JSON.parse(json);
    } catch {
      return '--json is not JSON';
    }
    const parsed = FindingsRequestSchema.safeParse(Array.isArray(raw) ? { findings: raw } : raw);
    if (!parsed.success)
      return `--json is not usable: ${parsed.error.issues[0]?.path.join('.') ?? ''} ${parsed.error.issues[0]?.message ?? ''}`.trim();
    return parsed.data;
  }
  const lens = textOf(invocation, 'lens');
  const severity = textOf(invocation, 'severity');
  const text = textOf(invocation, 'text');
  if (lens === undefined || severity === undefined || text === undefined)
    return '--lens, --severity and --text are required (or send --json)';
  const evidence = [];
  for (const pair of listOf(invocation, 'evidence')) {
    const piece = evidenceOf(pair);
    if (piece === undefined)
      return `--evidence wants kind:detail with a kind of ${EVIDENCE_KINDS.join(', ')}, not "${pair}"`;
    evidence.push(piece);
  }
  const at = textOf(invocation, 'at');
  const issue = textOf(invocation, 'issue');
  const reach = textOf(invocation, 'reach');
  const parsed = FindingsRequestSchema.safeParse({
    findings: [
      {
        lens,
        severity,
        text,
        evidence,
        outsideDiff: has(invocation, 'outside-diff'),
        ...(at === undefined ? {} : placeOf(at)),
        ...(issue === undefined ? {} : { issue }),
        ...(reach === undefined ? {} : { reachPath: reach }),
      },
    ],
  });
  return parsed.success
    ? parsed.data
    : `the finding is not usable: ${parsed.error.issues[0]?.path.join('.') ?? ''} ${parsed.error.issues[0]?.message ?? ''}`.trim();
};

/**
 * `fy round …` (E9): what a reviewer ferret uses to give its findings and verdict, and what anyone uses to read a round. It replaces
 * the `fy loop report` the templates once mentioned. Each write mints ONE request id, so a retry is the same request.
 */
export function buildRoundVerbs(client: PluginClient, io: TerminalIo): Record<RoundVerb, VerbHandler> {
  const usage = (message: string): number => {
    io.err(`${message}\n`);
    return USAGE;
  };
  const headers = () => ({ 'x-fy-request-id': crypto.randomUUID() });
  const taskOf = (invocation: VerbInvocation): string | undefined => {
    const task = invocation.args[0];
    return task === undefined || task === '' ? undefined : task;
  };
  return {
    'round show': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      const round = textOf(invocation, 'round');
      if (round !== undefined && !/^[1-9][0-9]{0,5}$/u.test(round)) return usage('--round is a whole number from 1');
      const answer = RoundsAnswerSchema.parse(
        await client.call('GET /v1/rounds/:task', {
          params: { task },
          ...(round === undefined ? {} : { query: { round } }),
        }),
      );
      io.out(has(invocation, 'json') ? JSON.stringify(answer) : renderRound(answer));
      return OK;
    },
    'round finding': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      const body = findingsOf(invocation);
      if (typeof body === 'string') return usage(body);
      const answer = FindingsAnswerSchema.parse(
        await client.call('POST /v1/rounds/:task/findings', { params: { task }, body, headers: headers() }),
      );
      io.out(renderFindings(answer));
      return OK;
    },
    'round verdict': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      if (has(invocation, 'ready') === has(invocation, 'blocked')) return usage('choose --ready or --blocked');
      const sha = textOf(invocation, 'sha');
      if (sha === undefined) return usage('--sha is required: the full commit you reviewed');
      const answer = VerdictAnswerSchema.parse(
        await client.call('POST /v1/rounds/:task/verdict', {
          params: { task },
          body: { verdict: has(invocation, 'ready') ? 'ready' : 'blocked', sha },
          headers: headers(),
        }),
      );
      io.out(renderVerdict(answer));
      return OK;
    },
  };
}
