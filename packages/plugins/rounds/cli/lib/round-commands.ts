import {
  type EndpointsClient,
  endpointsClient,
  type PluginClient,
  type TerminalIo,
  type VerbHandler,
  type VerbInvocation,
} from '@ferretry/kernel/manifest';
import { SHOWN_COMMANDS } from '@ferretry/plugin-loops/contract';
import {
  EVIDENCE_KINDS,
  type EvidenceKind,
  type FindingsRequest,
  type RoundsAnswer,
} from '@ferretry/plugin-loops/contract';
import { LoopsEndpoints } from '../../contract/index.ts';
import { renderDesign, renderFindings, renderRound, renderRuling, renderVerdict } from './round-render.ts';

const OK = 0;
const USAGE = 2;

type RoundVerb = 'round show' | 'round finding' | 'round verdict' | 'round rule' | 'round design';

/** A sentence for a person: how they asked is wrong. Thrown by the readers below, answered as usage before anything is sent. */
class Usage extends Error {}

/**
 * How many times `--name` was WRITTEN, when the shell says. It keeps one value per name and lets a later occurrence overwrite an
 * earlier one (a bare repeat erases the values before it), so the count is read from the names it hands over in order
 * (`written`, present whenever any name repeats) and compared with what survived. `undefined` when no name repeated: each
 * option then stands for the one time it was written.
 */
const writtenCount = (invocation: VerbInvocation, name: string): number | undefined =>
  invocation.written?.filter(each => each === name).length;

/**
 * The words an option holds, read the way the shell's one rule reads them (`--name value`, `--name=value`, a repeat is a list).
 * An option that wants a value but was written bare (`--evidence --issue` reads `--evidence` as a switch), negated
 * (`--no-text`) or MIXED into a repeat (`--evidence a --evidence --evidence b`: the bare one erased `a`) is refused here, so a
 * value is never dropped and the write is never made without it.
 */
const wordsOf = (invocation: VerbInvocation, name: string): readonly string[] => {
  const value = invocation.options[name];
  if (value === undefined) return [];
  const words =
    typeof value === 'string' ? [value] : Array.isArray(value) ? [...(value as readonly string[])] : undefined;
  if (words === undefined || (writtenCount(invocation, name) ?? words.length) !== words.length)
    throw new Usage(`--${name} needs a value each time it is written (\`--${name} <value>\` or \`--${name}=<value>\`)`);
  return words;
};
/** The one value of an option that is given at most once. */
const textOf = (invocation: VerbInvocation, name: string): string | undefined => {
  const given = wordsOf(invocation, name);
  if (given.length > 1) throw new Usage(`--${name} is given once, not ${String(given.length)} times`);
  return given[0];
};
const listOf = wordsOf;
/**
 * A switch: `--name` and `--name=true` are on; `--no-name` and `--name=false` are off; anything else is not a switch's value.
 * It is written at most once: a repeat (`--x=true --no-x`) leaves only the last, and a person who wrote both has not said which.
 */
const has = (invocation: VerbInvocation, name: string): boolean => {
  const value = invocation.options[name];
  if ((writtenCount(invocation, name) ?? 0) > 1) throw new Usage(`--${name} is a switch: write it once`);
  if (value === undefined || value === false || value === 'false') return false;
  if (value === true || value === 'true') return true;
  throw new Usage(`--${name} is a switch: write it alone, or --${name}=true or --${name}=false`);
};

/** `src/a.ts:40` is a file and a line; a name with no `:<digits>` ending is a file alone. */
const placeOf = (at: string): { file: string; line?: number } => {
  const match = /^(.+):([1-9][0-9]*)$/u.exec(at);
  return match === null ? { file: at } : { file: match[1] as string, line: Number(match[2]) };
};

/** `test:the name` is a piece of evidence of kind `test`. The detail may hold colons. */
const evidenceOf = (pair: string): { kind: EvidenceKind; detail: string } | undefined => {
  const at = pair.indexOf(':');
  const kind = pair.slice(0, at);
  return at < 1 || !(EVIDENCE_KINDS as readonly string[]).includes(kind)
    ? undefined
    : { kind: kind as EvidenceKind, detail: pair.slice(at + 1) };
};

/** The needs a verdict addresses: each flag's words are finding ids, comma separated, each closed with the outcome the flag names. */
const idsOf = (
  words: readonly string[],
  outcome: 'resolved' | 'not-reproduced',
): readonly { finding: string; outcome: 'resolved' | 'not-reproduced' }[] =>
  words
    .flatMap(word => word.split(','))
    .map(id => id.trim())
    .filter(id => id !== '')
    .map(finding => ({ finding, outcome }));

/** Every flag that names a finding's field: none may ride beside `--json`, which holds the whole finding. */
const FINDING_FLAGS = ['issue', 'outside-diff', 'lens', 'severity', 'text', 'evidence', 'at', 'reach'] as const;

/** The findings a person named, from flags or from `--json`, or the sentence that says what is wrong with how they asked. */
const findingsOf = (invocation: VerbInvocation): FindingsRequest | string => {
  const sha = textOf(invocation, 'sha');
  const json = textOf(invocation, 'json');
  if (json !== undefined) {
    // `--json` is INSTEAD of the flags: a flag beside it would be silently dropped (a repeat named by `--issue` filed as a new issue).
    const beside = FINDING_FLAGS.filter(
      name => invocation.options[name] !== undefined || (writtenCount(invocation, name) ?? 0) > 0,
    );
    if (beside.length > 0) return `--json holds the whole finding: drop ${beside.map(name => `--${name}`).join(', ')}`;
    let raw: unknown;
    try {
      raw = JSON.parse(json);
    } catch {
      return '--json is not JSON';
    }
    const parsed = LoopsEndpoints.submitFindings.request.safeParse(
      Array.isArray(raw) ? { sha, findings: raw } : { sha, ...(raw as object) },
    );
    if (!parsed.success)
      return `--json is not usable: ${parsed.error.issues[0]?.path.join('.') ?? ''} ${parsed.error.issues[0]?.message ?? ''}`.trim();
    return parsed.data;
  }
  if (sha === undefined) return '--sha is required: the full commit you reviewed';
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
  const parsed = LoopsEndpoints.submitFindings.request.safeParse({
    sha,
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
 * A round, read to the END. The daemon answers a long list in pages cut to what a session carries, with a cursor for the rest;
 * this follows each cursor until both lists have ended and hands back one whole answer. The round is pinned after the first page
 * (a newer round opening between pages must not mix two rounds), and a cursor that does not move is refused rather than looped on.
 */
const readRound = async (
  api: EndpointsClient<typeof LoopsEndpoints>,
  task: string,
  round: string | undefined,
): Promise<RoundsAnswer> => {
  const readPage = async (query: Record<string, string>): Promise<RoundsAnswer> =>
    await api.round({ params: { task }, ...(Object.keys(query).length === 0 ? {} : { query }) });
  const first = await readPage(round === undefined ? {} : { round });
  let whole = first;
  let more = first.more;
  while (more.findings !== null || more.rulings !== null) {
    const query: Record<string, string> = {
      ...(first.round === null ? {} : { round: String(first.round.n) }),
      findingsAfter: more.findings ?? 'end',
      rulingsAfter: more.rulings ?? 'end',
    };
    const page = await readPage(query);
    if (
      (more.findings !== null && page.more.findings === more.findings) ||
      (more.rulings !== null && page.more.rulings === more.rulings)
    )
      throw new Error(`the daemon answered the same page of ${task} twice`);
    whole = {
      ...whole,
      round:
        whole.round === null
          ? null
          : { ...whole.round, findings: [...whole.round.findings, ...(page.round?.findings ?? [])] },
      rulings: [...whole.rulings, ...page.rulings],
    };
    more = page.more;
  }
  return { ...whole, more: { findings: null, rulings: null } };
};

/**
 * `fy round …` (E9): what a reviewer ferret uses to give its findings and verdict, and what anyone uses to read a round. It replaces
 * the `fy loop report` the templates once mentioned. Each write mints ONE request id, so a retry is the same request.
 */
export function buildRoundVerbs(client: PluginClient, io: TerminalIo): Record<RoundVerb, VerbHandler> {
  const api = endpointsClient(LoopsEndpoints, client);
  const usage = (message: string): number => {
    io.err(`${message}\n`);
    return USAGE;
  };
  const headers = () => ({ 'x-fy-request-id': crypto.randomUUID() });
  const taskOf = (invocation: VerbInvocation): string | undefined => {
    const task = invocation.args[0];
    return task === undefined || task === '' ? undefined : task;
  };
  const guarded =
    (handler: VerbHandler): VerbHandler =>
    async invocation => {
      try {
        return await handler(invocation);
      } catch (error) {
        if (error instanceof Usage) return usage(error.message);
        throw error;
      }
    };
  const verbs: Record<RoundVerb, VerbHandler> = {
    'round rule': async invocation => {
      const task = taskOf(invocation);
      const issue = invocation.args[1];
      if (task === undefined || issue === undefined || issue === '')
        return usage(
          `name the task and the issue (for example: ${SHOWN_COMMANDS.roundRule('F12').replace('<issue>', 'iss-4')})`,
        );
      const reason = textOf(invocation, 'reason');
      if (reason === undefined) return usage('--reason is required: why it does not block');
      const given = [];
      for (const pair of listOf(invocation, 'evidence')) {
        const piece = evidenceOf(pair);
        if (piece === undefined)
          return usage(`--evidence wants kind:detail with a kind of ${EVIDENCE_KINDS.join(', ')}, not "${pair}"`);
        given.push(piece);
      }
      const ruling = await api.rule({
        params: { task },
        body: { issue, reason, ...(given.length === 0 ? {} : { given }) },
        headers: headers(),
      });
      io.out(has(invocation, 'json') ? JSON.stringify(ruling) : renderRuling(ruling));
      return OK;
    },
    'round show': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      const round = textOf(invocation, 'round');
      if (round !== undefined && !/^[1-9][0-9]{0,5}$/u.test(round)) return usage('--round is a whole number from 1');
      const json = has(invocation, 'json');
      const answer = await readRound(api, task, round);
      // The small notes of the whole run are listed, so the other rounds' findings are read too (never for --json or a named round).
      const others =
        json || round !== undefined || answer.round === null
          ? []
          : // One round that cannot be read must not stop the one asked for: its notes are left out, the rest is shown.
            (
              await Promise.allSettled(
                answer.rounds.filter(n => n !== answer.round?.n).map(n => readRound(api, task, String(n))),
              )
            ).flatMap(each => (each.status === 'fulfilled' ? [each.value] : []));
      io.out(
        json
          ? JSON.stringify(answer)
          : renderRound(
              answer,
              others.flatMap(other => other.round?.findings ?? []),
            ),
      );
      return OK;
    },
    'round finding': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      const body = findingsOf(invocation);
      if (typeof body === 'string') return usage(body);
      const answer = await api.submitFindings({ params: { task }, body, headers: headers() });
      io.out(renderFindings(answer));
      return OK;
    },
    'round verdict': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      if (has(invocation, 'ready') === has(invocation, 'blocked')) return usage('choose --ready or --blocked');
      const sha = textOf(invocation, 'sha');
      if (sha === undefined) return usage('--sha is required: the full commit you reviewed');
      const addresses = [
        ...idsOf(listOf(invocation, 'resolved'), 'resolved'),
        ...idsOf(listOf(invocation, 'not-reproduced'), 'not-reproduced'),
      ];
      const answer = await api.submitVerdict({
        params: { task },
        body: {
          verdict: has(invocation, 'ready') ? 'ready' : 'blocked',
          sha,
          ...(addresses.length === 0 ? {} : { addresses }),
        },
        headers: headers(),
      });
      io.out(renderVerdict(answer));
      return OK;
    },
    'round design': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      const parsed = LoopsEndpoints.submitDesign.request.safeParse({
        decision: textOf(invocation, 'decision'),
        invariant: textOf(invocation, 'invariant'),
        why: textOf(invocation, 'why'),
      });
      if (!parsed.success)
        return usage(
          `the design answer is not usable: --decision patch|redesign, --invariant and --why are all required (${parsed.error.issues[0]?.path.join('.') ?? ''} ${parsed.error.issues[0]?.message ?? ''})`.trim(),
        );
      const answer = await api.submitDesign({ params: { task }, body: parsed.data, headers: headers() });
      io.out(renderDesign(answer));
      return OK;
    },
  };
  return {
    'round rule': guarded(verbs['round rule']),
    'round show': guarded(verbs['round show']),
    'round finding': guarded(verbs['round finding']),
    'round verdict': guarded(verbs['round verdict']),
    'round design': guarded(verbs['round design']),
  };
}
