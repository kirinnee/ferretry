/**
 * THE PACK'S STATE-CHANGES LOG (`GET /v1/ferrets/:ferretId/pack/events`; docs/pack-mode.md). A pure fold of the few facts it
 * needs about each member: no figures, no excerpts, so no ferret's own words and nothing to mask.
 *
 * EVERY EVENT TAKES ITS TIME FROM ITS OWN SOURCE, and a fact with no source time is never given another one:
 *  - started / ended / at its prompt — the Ferrets record's own times (`createdAt`; `stateAt`, which only moves when the
 *    ferret's state does);
 *  - a PR opened / merged — the times GitHub gave the board's PR cache (`openedAt`, `mergedAt`).
 * What is only true NOW — a failing check (GitHub gives no time for it), a question waiting on you, a PR whose opening time was
 * never cached — is `status`: a current line with no time. Dating it by `stateAt` once made an old merge look new whenever the
 * ferret went idle, and reordered the log.
 */
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import {
  PACK_EVENTS_DEFAULT,
  PACK_EVENTS_MAX,
  PACK_STATUS_MAX,
  type PackEvent,
  type PackEvents,
  type PackRow,
  type PackRowState,
  type PackStatus,
  type PackStatusKind,
} from '../../contract/index.ts';

/** What the log needs to know about one member, and nothing else. */
export interface PackEventFact {
  readonly id: string;
  readonly name: string;
  readonly parent?: string | undefined;
  readonly state: PackRowState;
  /** The Ferrets record's own times: when it was born, and when its state last changed. */
  readonly createdAt: Instant;
  readonly stateAt: Instant;
  readonly pr?: PackRow['pr'];
}

/** The limit a request asked for, clamped to what a read may return; anything unreadable is the default. */
export function eventLimit(raw: string | null | undefined): number {
  const asked = raw === null || raw === undefined || raw.trim() === '' ? Number.NaN : Number(raw);
  if (!Number.isInteger(asked) || asked < 1) return PACK_EVENTS_DEFAULT;
  return Math.min(asked, PACK_EVENTS_MAX);
}

const prWords = (pr: NonNullable<PackRow['pr']>): string => `${pr.draft ? 'draft ' : ''}#${pr.number}`;

/** Every event and every undated status one member yields, in no particular order. */
function factsOf(
  fact: PackEventFact,
  names: ReadonlyMap<string, string>,
  rootName: string,
): { readonly events: readonly PackEvent[]; readonly status: readonly (PackStatus & { readonly rank: number })[] } {
  const events: PackEvent[] = [];
  const status: (PackStatus & { readonly rank: number })[] = [];
  const says = (kind: PackStatusKind, rank: number, text: string): void => {
    status.push({ ferret: fact.id, kind, rank, text });
  };
  const parentName = fact.parent === undefined ? rootName : (names.get(fact.parent) ?? rootName);
  events.push({ at: fact.createdAt, ferret: fact.id, kind: 'started', text: `${parentName} started ${fact.name}` });
  const pr = fact.pr;
  if (pr?.state === 'merged') {
    if (pr.mergedAt === undefined) says('pr-merged', 3, `${fact.name}’s #${pr.number} is merged`);
    else events.push({ at: pr.mergedAt, ferret: fact.id, kind: 'merged', text: `${fact.name}’s #${pr.number} merged` });
  } else if (pr?.state === 'open') {
    if (pr.openedAt === undefined) says('pr-open', 2, `${fact.name} has ${prWords(pr)} open`);
    else
      events.push({ at: pr.openedAt, ferret: fact.id, kind: 'pr-opened', text: `${fact.name} opened ${prWords(pr)}` });
    if (pr.checks === 'failing') says('ci-failing', 1, `${fact.name}’s #${pr.number}: CI failing`);
  }
  if (fact.state === 'ended')
    events.push({ at: fact.stateAt, ferret: fact.id, kind: 'ended', text: `${fact.name} finished` });
  else if (fact.state === 'needs-you') says('asked', 0, `${fact.name} is waiting on you`);
  else if (fact.state === 'waiting')
    events.push({ at: fact.stateAt, ferret: fact.id, kind: 'idle', text: `${fact.name} is at its prompt` });
  return { events, status };
}

/**
 * The log, newest first, cut to `limit` (`total` is how many there were before the cut), and what is true now, needs-you
 * first, cut to {@link PACK_STATUS_MAX}.
 */
export function buildPackEvents(
  root: { readonly id: string; readonly name: string },
  members: readonly PackEventFact[],
  limit: number,
  nowMs: number,
): PackEvents {
  const names = new Map(members.map(member => [member.id, member.name] as const));
  const built = members.map(member => factsOf(member, names, root.name));
  const events = built
    .flatMap(one => one.events)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.text.localeCompare(b.text));
  const status = built.flatMap(one => one.status).sort((a, b) => a.rank - b.rank || a.text.localeCompare(b.text));
  return {
    root: { id: root.id, name: root.name },
    at: instantFromEpochMs(nowMs),
    total: events.length,
    events: events.slice(0, limit),
    status: status.slice(0, PACK_STATUS_MAX).map(({ ferret, kind, text }) => ({ ferret, kind, text })),
    statusTotal: status.length,
  };
}
