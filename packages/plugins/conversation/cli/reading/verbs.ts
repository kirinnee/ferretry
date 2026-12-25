import { ASK_REFERENCE_SIGIL } from '@ferretry/core-asks/contract/v2';
import type { CliContext, VerbHandler, VerbInvocation } from '@ferretry/kernel/manifest';
import {
  type KeepResult,
  type LinkListing,
  type LinkPreview,
  MAX_WORK_SEARCH_OFFSET,
  WORK_SEARCH_WIRE_VERSION,
  type TranscriptPage,
  type WorkHit,
  type WorkSearchResponse,
} from '../../contract/index.ts';
import { CHECK_READ_BYTES, checkMessage, diagnosticText, findingLine } from './check.ts';
import { checkFace, FACE_CHECK_NOTE, looksLikeFace } from './face-check.ts';
import { RENDER_GUIDE_TOPICS, renderGuideSection, renderGuideSectionName } from './guide.ts';
import { FACE_EXAMPLES_TEXT, FACE_GUIDE_TEXT, FACE_TYPES_TEXT } from './guide-face-text.ts';
import { RENDER_GUIDE_SECTION } from './guide-text.ts';

/**
 * What the reading verbs need of the CLI: the generated client, the terminal, (for `--since`) the time and (for
 * `render check`) the shell's file reader.
 */
type Context = Pick<CliContext<never>, 'client' | 'io' | 'clock' | 'readText'>;

/** `<n>d`, `<n>h` or `<n>w` — the only duration grammar `--since` accepts (v4's). */
const SINCE_PATTERN = /^(\d+)(d|h|w)$/u;
const SINCE_UNIT_MS = { h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 } as const;

const BIN = 'fy';

const option = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
};
const flag = (invocation: VerbInvocation, name: string): boolean => invocation.options[name] === true;
const words = (invocation: VerbInvocation): string => invocation.args.join(' ').trim();

/** A refusal said in one sentence on stderr, exit code 2 (a usage error), as the CLI's controllers do. */
class Usage extends Error {}

const number = (invocation: VerbInvocation, name: string): number | undefined => {
  const typed = option(invocation, name);
  if (typed === undefined) return undefined;
  const value = Number(typed);
  if (!Number.isInteger(value) || value < 0) throw new Usage(`--${name} is a whole number`);
  return value;
};

const flat = (text: string): string => text.replace(/\s+/gu, ' ').trim();
const clip = (text: string, width: number): string => (text.length <= width ? text : `${text.slice(0, width - 1)}…`);

/** `&F303` for a card, `^A3` for an ask: how a hit is cited. */
const reference = (hit: WorkHit): string => `${hit.kind === 'card' ? '&' : ASK_REFERENCE_SIGIL}${hit.id}`;

/** The matching line, unless it only repeats the title or the id the reader already sees. */
const matchLine = (hit: WorkHit): string => {
  if (hit.match.field === 'id' || hit.match.field === 'title') return '';
  const line = flat(hit.match.line);
  return line === '' || line === flat(hit.title) ? '' : clip(line, 100);
};

/** Hits as aligned lines: `&F303  card  In progress  Title — the matching line`. */
function renderHits(hits: readonly WorkHit[], own: string | undefined): string[] {
  const rows = hits.map(hit => ({ hit, ref: reference(hit) }));
  const refWidth = Math.max(0, ...rows.map(row => row.ref.length));
  const kindWidth = Math.max(0, ...rows.map(row => row.hit.kind.length));
  const standingWidth = Math.max(0, ...rows.map(row => row.hit.standing.length));
  return rows.map(({ hit, ref }) => {
    const match = matchLine(hit);
    const mine = hit.kind === 'ask' && own !== undefined && hit.ferret === own;
    return [
      `${ref.padEnd(refWidth)}  ${hit.kind.padEnd(kindWidth)}  ${hit.standing.padEnd(standingWidth)}  ${flat(hit.title)}`,
      match === '' ? '' : ` — ${match}`,
      mine ? `  (yours — ${BIN} agenda show ${hit.id})` : '',
    ].join('');
  });
}

const INDEXING_LINE =
  'Still reading your conversation history; this list is what is read so far. Run it again in a moment.';

function renderListing(listing: LinkListing): string {
  const indexing = listing.indexing === true ? [INDEXING_LINE] : [];
  if (listing.conversations.length === 0) return ['No conversations match.', ...indexing].join('\n');
  const lines = listing.conversations.map(row => {
    const kept = row.keptBy === undefined ? '' : `  (kept by ${row.keptBy})`;
    const also = row.alsoOnComputer === true ? '  (also in your own history)' : '';
    const floor = row.turnsAtLeast === true ? '+' : '';
    return `${row.id}  ${row.harness}  ${row.lastActivityAt.slice(0, 16).replace('T', ' ')}  ${String(row.turns)}${floor} turns  ${clip(flat(row.name ?? row.preview), 80)}${kept}${also}`;
  });
  const more =
    listing.matched !== undefined && listing.matched > listing.conversations.length
      ? [
          `Showing ${String(listing.conversations.length)} of ${String(listing.matched)}; narrow it, or raise --limit (at most 200).`,
        ]
      : [];
  const where = Object.entries(listing.skippedBy ?? {}).map(([harness, count]) => `${String(count)} ${harness}`);
  const skipped =
    listing.skipped > 0
      ? [
          `${String(listing.skipped)} could not be read and are not listed${where.length > 0 ? ` (${where.join(', ')})` : ''}.`,
        ]
      : [];
  return [...lines, ...more, ...skipped, ...indexing].join('\n');
}

function renderKeep(result: KeepResult): string {
  return [
    ...result.kept.map(each => `kept ${each.id} as ${each.name} (${each.ferret}, ${each.state})`),
    ...result.refused.map(each => `refused ${each.id}: ${each.reason}`),
  ].join('\n');
}

function renderTranscriptPage(page: TranscriptPage): string {
  const lines = page.messages.map(message => `${message.point}  ${message.role}: ${flat(message.text)}`);
  const next = page.nextCursor === null ? [] : [`next: --cursor ${page.nextCursor}`];
  return [...lines, ...next].join('\n');
}

/**
 * The reading verbs: logs, search, render guide, link (list, preview, keep) and transcript. Each is one client call and one
 * rendering; a refusal is a sentence on stderr and a non-zero exit, never a stack.
 */
export function readingVerbs({ client, io, clock, readText }: Context) {
  /** `--since` is a duration on the command line and an ISO instant on the wire: this is the bridge (v4's `sinceInstant`). */
  const sinceInstant = (value: string): string => {
    const match = SINCE_PATTERN.exec(value.trim());
    if (match === null) throw new Usage(`--since takes <n>d, <n>h or <n>w (e.g. 7d), not ${JSON.stringify(value)}`);
    const ago = Number(match[1]) * SINCE_UNIT_MS[match[2] as 'd' | 'h' | 'w'];
    if (clock === undefined) throw new Error('--since needs the shell’s clock, which this fy does not give a verb yet');
    return new Date(clock.nowMs() - ago).toISOString();
  };
  const guarded =
    // biome-ignore lint/suspicious/noConfusingVoidType: a verb returns an exit code, or nothing for 0
    (run: (invocation: VerbInvocation) => Promise<number | void>): VerbHandler =>
    async invocation => {
      try {
        return (await run(invocation)) ?? 0;
      } catch (error) {
        io.err(`${error instanceof Error ? error.message : String(error)}\n`);
        return error instanceof Usage ? 2 : 1;
      }
    };
  const print = (text: string): void => io.out(text.endsWith('\n') ? text : `${text}\n`);

  /** The topics of faces (piece 7) have a text of their own, made from docs/fy-face.md and the seam (`guide-face-text.ts`). */
  const FACE_TOPICS: Readonly<Record<string, string>> = {
    face: FACE_GUIDE_TEXT,
    'face-types': FACE_TYPES_TEXT,
    'face-examples': FACE_EXAMPLES_TEXT,
  };
  const guide = guarded(async invocation => {
    const topic = invocation.args[0];
    if (topic !== undefined && Object.hasOwn(FACE_TOPICS, topic)) {
      print(FACE_TOPICS[topic] as string);
      return;
    }
    if (topic === undefined) {
      const commands = RENDER_GUIDE_TOPICS.map(each => `${BIN} render guide ${each}`).join('\n');
      print(`${section('overview')}\n\n${commands}`);
      return;
    }
    const name = renderGuideSectionName(topic);
    if (name === undefined) throw new Usage(`no topic ${topic} — one of ${RENDER_GUIDE_TOPICS.join(', ')}`);
    print(section(name));
  });
  /**
   * `fy render check <file|->`: the doccheck for a message, run by the agent that wrote it. A problem is a line
   * `line N: …`; an error (not a warning) makes the exit code 1. A file that cannot be read is a usage error (2), so
   * "1" always means "the message has a problem".
   */
  const renderCheck = guarded(async invocation => {
    const path = invocation.args[0];
    if (path === undefined) throw new Usage(`name the message: ${BIN} render check <file|->`);
    if (readText === undefined) throw new Error('this fy has no file reader for render check');
    // Bounded: a file or a pipe far past the cap is never held whole, and the path is escaped like any message text.
    const text = await readText(path, CHECK_READ_BYTES).catch(() => {
      throw new Usage(`cannot read ${diagnosticText(path)}`);
    });
    // A face file (its first line, or an .html path) is read by the face rules: it never runs the face.
    if (looksLikeFace(path, text)) {
      const faceFindings = checkFace(text);
      const lines = faceFindings.map(findingLine);
      print([...(lines.length === 0 ? ['no problems found'] : lines), `(${FACE_CHECK_NOTE})`].join('\n'));
      return faceFindings.some(finding => finding.level === 'error') ? 1 : 0;
    }
    const findings = checkMessage(text);
    if (findings.length === 0) return print('no problems found');
    print(findings.map(findingLine).join('\n'));
    return findings.some(finding => finding.level === 'error') ? 1 : 0;
  });
  const section = (name: string): string => {
    const body = renderGuideSection(RENDER_GUIDE_SECTION, name);
    if (body === undefined || body === '') throw new Error(`the shipped guide has no ### ${name} section`);
    return body;
  };

  return {
    /** R265: the tail of a ferret's own transcript, as text. `--turn` reads one explicitly bounded turn. */
    logs: guarded(async invocation => {
      const ferret = invocation.args[0];
      if (ferret === undefined) throw new Usage(`name the ferret: ${BIN} logs <ferret>`);
      const turn = number(invocation, 'turn');
      const limit = number(invocation, 'limit');
      const query = {
        ...(turn === undefined ? {} : { turn: String(turn) }),
        ...(limit === undefined ? {} : { limit: String(limit) }),
      };
      print(await client.call<string>('GET /v1/ferrets/:ferretId/logs', { params: { ferretId: ferret }, query }));
    }),

    search: guarded(async invocation => {
      const query = words(invocation);
      if (query === '') throw new Usage(`say what to look for: ${BIN} search <words...>`);
      const kind = option(invocation, 'kind');
      // The daemon reads every spelling (`wire-search.ts`): `card` is the old name of `task`; `topic` and `agenda` read the ask row's own kind.
      if (
        kind !== undefined &&
        kind !== 'task' &&
        kind !== 'card' &&
        kind !== 'ask' &&
        kind !== 'agenda' &&
        kind !== 'topic'
      )
        throw new Usage('--kind is one of task | ask | topic | agenda');
      const state = option(invocation, 'state');
      if (state !== undefined && state !== 'open' && state !== 'closed' && state !== 'all')
        throw new Usage('--state is one of open | closed | all');
      const limit = number(invocation, 'limit');
      const offset = number(invocation, 'offset');
      if (offset !== undefined && offset > MAX_WORK_SEARCH_OFFSET)
        throw new Usage(`--offset is at most ${String(MAX_WORK_SEARCH_OFFSET)}: narrow the search instead`);
      const cursor = option(invocation, 'cursor');
      const topic = option(invocation, 'topic');
      const answer = await client.call<WorkSearchResponse>('GET /v1/search', {
        query: {
          q: query,
          // The paging metadata (`next`, `partial`, `truncated`) is sent only to a caller that asks for it.
          v: String(WORK_SEARCH_WIRE_VERSION),
          ...(kind === undefined ? {} : { kind }),
          ...(state === undefined ? {} : { state }),
          ...(flag(invocation, 'open') ? { open: 'true' } : {}),
          ...(flag(invocation, 'all') ? { all: 'true' } : {}),
          ...(option(invocation, 'project') === undefined ? {} : { project: option(invocation, 'project') as string }),
          ...(topic === undefined ? {} : { topic }),
          ...(limit === undefined ? {} : { limit: String(limit) }),
          ...(offset === undefined ? {} : { offset: String(offset) }),
          ...(cursor === undefined ? {} : { cursor }),
        },
      });
      if (flag(invocation, 'json')) return print(JSON.stringify(answer, null, 2));
      const older =
        answer.olderHidden === undefined || answer.olderHidden < 1
          ? []
          : [
              `${String(answer.olderHidden)} older closed ${answer.olderHidden === 1 ? 'item' : 'items'} hidden — ${BIN} search --all ${query}`,
            ];
      // A search that ran out of its time says so: an empty answer is then "not found yet", never "nothing there".
      const partial =
        answer.building === true
          ? [
              `The index is still being built (a one-time job after an upgrade): the tasks are not searched yet. Try again in a moment.`,
            ]
          : answer.partial === true
            ? [
                `The search ran out of time before every store answered: this is only what was read. Try again, or narrow it with --kind, --open, --topic or --project.`,
              ]
            : [];
      if (answer.hits.length === 0) {
        const subject =
          kind === 'card' || kind === 'task'
            ? 'tasks'
            : kind === 'ask'
              ? 'asks'
              : kind === 'topic' || kind === 'agenda'
                ? `${kind}s`
                : 'tasks or asks';
        return print(
          [
            answer.partial === true ? `No ${subject} found for “${query}” yet.` : `No ${subject} match “${query}”.`,
            ...partial,
            ...older,
          ].join('\n'),
        );
      }
      const first = (offset ?? 0) + 1;
      const shown = (offset ?? 0) + answer.hits.length;
      const more =
        answer.next !== undefined
          ? [
              `Showing ${String(first)}-${String(shown)} of ${String(answer.total)}; the next page is --cursor ${answer.next}`,
            ]
          : [];
      // The pages end before every match: the search keeps the best of each store, so the way to the rest is a narrower query.
      const truncated =
        answer.truncated === true
          ? [
              `More matched than the search looked at (${String(answer.total)} reachable); narrow it with --kind, --open, --topic or --project.`,
            ]
          : [];
      print(
        [...renderHits(answer.hits, option(invocation, 'ferret')), ...more, ...truncated, ...partial, ...older].join(
          '\n',
        ),
      );
    }),

    /** `fy render` with nothing after it is the guide, as it always was. */
    render: guide,
    'render guide': guide,
    'render check': renderCheck,

    'link [query...]': guarded(async invocation => {
      const q = words(invocation);
      const limit = number(invocation, 'limit');
      const listing = await client.call<LinkListing>('GET /v1/links/conversations', {
        query: {
          ...(q === '' ? {} : { q }),
          ...(option(invocation, 'harness') === undefined ? {} : { harness: option(invocation, 'harness') as string }),
          ...(option(invocation, 'source') === undefined ? {} : { source: option(invocation, 'source') as string }),
          ...(option(invocation, 'since') === undefined
            ? {}
            : { since: sinceInstant(option(invocation, 'since') as string) }),
          ...(limit === undefined ? {} : { limit: String(limit) }),
        },
      });
      print(flag(invocation, 'json') ? JSON.stringify(listing, null, 2) : renderListing(listing));
    }),

    'link preview': guarded(async invocation => {
      const [harness, id] = invocation.args;
      if (harness === undefined || id === undefined) throw new Usage(`${BIN} link preview <harness> <conversation-id>`);
      const preview = await client.call<LinkPreview>('GET /v1/links/conversations/:harness/:conversationId/preview', {
        params: { harness, conversationId: id },
      });
      print(
        flag(invocation, 'json')
          ? JSON.stringify(preview, null, 2)
          : preview.messages.map(message => `${message.role}: ${flat(message.text)}`).join('\n'),
      );
    }),

    /** Q19: keeping LINKS the conversation (read from the harness's own file); a copy is a separate request. */
    'link keep': guarded(async invocation => {
      const [harness, runtime, ...ids] = invocation.args;
      if (harness === undefined || runtime === undefined || ids.length === 0)
        throw new Usage(`${BIN} link keep <harness> <runtime> <conversation-id...> [--start]`);
      const result = await client.call<KeepResult>('POST /v1/links/conversations/keep', {
        body: { harness, runtime, conversations: ids.map(id => ({ id, start: flag(invocation, 'start') })) },
      });
      print(flag(invocation, 'json') ? JSON.stringify(result, null, 2) : renderKeep(result));
      return result.refused.length > 0 ? 1 : 0;
    }),

    /** G41: a page of the conversation as rows a caller may act on. `--tail` reads the newest, `--through` ends at a row. */
    transcript: guarded(async invocation => {
      const ferret = invocation.args[0];
      if (ferret === undefined) throw new Usage(`name the ferret: ${BIN} transcript <ferret>`);
      const limit = number(invocation, 'limit');
      const page = await client.call<TranscriptPage>('GET /v1/ferrets/:ferretId/messages', {
        params: { ferretId: ferret },
        query: {
          ...(option(invocation, 'cursor') === undefined ? {} : { cursor: option(invocation, 'cursor') as string }),
          ...(option(invocation, 'through') === undefined ? {} : { through: option(invocation, 'through') as string }),
          ...(flag(invocation, 'tail') ? { tail: '1' } : {}),
          ...(limit === undefined ? {} : { limit: String(limit) }),
        },
      });
      print(flag(invocation, 'json') ? JSON.stringify(page, null, 2) : renderTranscriptPage(page));
    }),
  } as const;
}
