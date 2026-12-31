/**
 * WHAT THE WARDEN SEES AND SAYS ABOUT A FERRET THE OWNER DRIVES — and never does anything about.
 *
 * `detectAnomalies` leaves a driven ferret out whole, because its anomalies lead to an investigation that may restart or stop a
 * ferret, and a driven ferret is the owner's. This file is the other half: the same detector run over the driven ferrets, kept to the kinds the ONE table (`interactive-gate.ts`) lets run
 * for a driven ferret, and turned into ONE owner notice per ferret and wait. No key is pressed, no ferret is started, stopped or
 * moved, no investigation is raised: it is SEE and TELL, nothing else.
 * The idle checks are not among them: a ferret a person drives may sit idle as long as its person likes.
 *
 * The table is the only rule: a kind runs here exactly when the row it belongs to says `runs`, so no `mode` check of its own sits
 * here. A driven ferret that DIED or stalled is not here at all: the sweep never hands those over, and the revive (`start-again`)
 * starts it again or says why not.
 *
 * A notice leaves by itself: each look closes the notices of a sighting that is gone (the ferret moved, the wait ended, the peer
 * came back). "Got it" counts for THAT wait only: the next wait is told again.
 */
import type { CheckId } from './interactive-gate.ts';
import { drivenMayRun, isDriven } from './interactive-gate.ts';
import { detectAnomalies, type WardenAnomalyKind, type WardenDetectOptions } from './detect.ts';
import { instantMs, pacificOf } from './time.ts';
import { livenessLedgerOf, type WardenSessionView } from './types.ts';

/** The kinds this file tells, and the row of the table each belongs to. */
const ROW_OF_KIND = {
  dead_monitor: 'dead-monitor-and-waits',
  declared_wait_overdue: 'dead-monitor-and-waits',
  peer_wait_unanswerable: 'dead-monitor-and-waits',
  agent_frozen: 'no-sign-of-life',
} as const satisfies Partial<Record<WardenAnomalyKind, CheckId>>;

/** What can be seen of a driven ferret. */
type DrivenKind = keyof typeof ROW_OF_KIND;

/** One thing seen about a driven ferret, with the facts its words need. */
export interface DrivenSighting {
  readonly sessionId: string;
  readonly kind: DrivenKind;
  /** When the wait began, for a wait: it names the wait, so a later wait is a new one. */
  readonly since?: string;
  /** For a watcher that is gone: the turn the ferret is on, so "Got it" is for that stretch of work and a later turn is told again. */
  readonly turn?: number;
  /** The time the wait said it would end by. */
  readonly until?: string;
  /** What the ferret said it waits for. */
  readonly condition?: string;
  /** For a ferret with no sign of life: the last sign of its own (a model line, a counter, a program), when the ledger knows it. */
  readonly lastSeen?: string;
  /** The ferret it waits for, by name. */
  readonly peer?: string;
  /** Whether that ferret is still a known ferret (it has ended) or is gone altogether. */
  readonly peerKnown?: boolean;
}

/** What else this look knows, so a sighting that is a false alarm of the whole machine, or somebody else's story, is not told. */
export interface DrivenLook {
  /** The monitor itself is stalled, or this daemon watches nothing: every ferret reads as unwatched, which is the machine's one line, not a ferret's. */
  readonly unwatched: boolean;
  /** Ferrets the Warden started again or moved in this very look: they are no longer what was seen. */
  readonly handled: ReadonlySet<string>;
}

/**
 * What the Warden sees about the ferrets the owner drives, for the kinds the table lets run. Pure. An autonomous ferret is never
 * in the answer (its anomalies are `detectAnomalies`' own). A wait that is both past its time and for an ended ferret is told once,
 * as the ended ferret.
 */
export function drivenSightings(
  sessions: readonly WardenSessionView[],
  nowMs: number,
  options: WardenDetectOptions,
  known: readonly WardenSessionView[] = sessions,
  look: DrivenLook = { unwatched: false, handled: new Set() },
): readonly DrivenSighting[] {
  const asAuto = (view: WardenSessionView): WardenSessionView =>
    isDriven(view.config.mode) ? { ...view, config: { ...view.config, mode: 'auto' } } : view;
  // The detector leaves an owner's terminal out whole; it is asked as if the ferret were autonomous, then cut to the table's rows.
  const asked = sessions.filter(view => isDriven(view.config.mode)).map(asAuto);
  const byId = new Map(sessions.map(view => [view.config.id, view]));
  const knownIds = new Set(known.map(view => view.config.id));
  const knownById = new Map(known.map(view => [view.config.id, view]));
  const found = detectAnomalies(asked, nowMs, options, known.map(asAuto)).anomalies.filter(anomaly => {
    if (look.handled.has(anomaly.sessionId)) return false;
    if (look.unwatched && anomaly.kind === 'dead_monitor') return false;
    // A helper the Warden just started again, or that crashed so lately the revive still means to start it, has not "ended": the next look says it if it stays down.
    if (anomaly.kind === 'peer_wait_unanswerable') {
      const peer = byId.get(anomaly.sessionId)?.state.waiting?.peer;
      if (peer !== undefined && look.handled.has(peer)) return false;
      const gone = peer === undefined ? undefined : knownById.get(peer)?.state;
      const at = gone === undefined ? undefined : instantMs(gone.finishedAt);
      if (
        (gone?.status === 'failed' || gone?.status === 'stalled') &&
        at !== undefined &&
        nowMs - at < REVIVE_STILL_TRYING_MS
      )
        return false;
    }
    const row = (ROW_OF_KIND as Partial<Record<WardenAnomalyKind, CheckId>>)[anomaly.kind];
    return row !== undefined && drivenMayRun(row, 'interactive');
  });
  const ended = new Set(
    found.filter(anomaly => anomaly.kind === 'peer_wait_unanswerable').map(anomaly => anomaly.sessionId),
  );
  return found
    .filter(anomaly => !(anomaly.kind === 'declared_wait_overdue' && ended.has(anomaly.sessionId)))
    .map((anomaly): DrivenSighting => {
      const wait = byId.get(anomaly.sessionId)?.state.waiting;
      const kind = anomaly.kind as DrivenKind;
      if (kind === 'dead_monitor') {
        // The turn number names the stretch of work the watcher is missing in; the core writes no turn start time, so none is told.
        const turn = byId.get(anomaly.sessionId)?.state.turn;
        return { sessionId: anomaly.sessionId, kind, ...(turn === undefined ? {} : { turn }) };
      }
      if (kind === 'agent_frozen') {
        const seen = lastSignOfLife(byId.get(anomaly.sessionId));
        return {
          sessionId: anomaly.sessionId,
          kind,
          ...(anomaly.since === undefined ? {} : { since: anomaly.since }),
          ...(seen === undefined ? {} : { lastSeen: seen }),
        };
      }
      return {
        sessionId: anomaly.sessionId,
        kind,
        ...(wait?.since === undefined ? {} : { since: wait.since }),
        ...(wait?.until === undefined ? {} : { until: wait.until }),
        // Words over the bound are left out whole: a cut before the mask could leave the first part of a secret that no mask knows.
        ...(wait?.condition === undefined || wait.condition === '' || wait.condition.length > KEPT_BEFORE_MASK
          ? {}
          : { condition: wait.condition }),
        ...(kind === 'peer_wait_unanswerable'
          ? {
              peer: wait?.peerName ?? wait?.peer ?? 'another ferret',
              peerKnown: wait?.peer !== undefined && knownIds.has(wait.peer),
            }
          : {}),
      };
    });
}

/** The newest of the ferret's own signs the monitor kept: its model line, a counter or token moving, a program of its own. */
function lastSignOfLife(view: WardenSessionView | undefined): string | undefined {
  if (view === undefined) return undefined;
  const ledger = livenessLedgerOf(view.state);
  const newest = [
    ledger.lastTranscriptAt,
    ledger.lastTokenAdvanceAt,
    ledger.lastCounterAdvanceAt,
    ledger.lastSubprocessAt,
  ]
    .map(stamp => instantMs(stamp))
    .filter((ms): ms is number => ms !== undefined)
    .reduce<number | undefined>((best, ms) => (best === undefined || ms > best ? ms : best), undefined);
  return newest === undefined ? undefined : new Date(newest).toISOString();
}

/** How long after a helper crashed the revive may still be about to start it (its backoff, the brake): it is not told as "ended" before. */
const REVIVE_STILL_TRYING_MS = 10 * 60_000;

/** The most of the ferret's own words that go to the mask; longer words are left out whole, never cut before the mask. */
const KEPT_BEFORE_MASK = 4000;

/** The words kept to a line, cut AFTER they are masked: a secret is masked whole, never cut first with its first part left standing. */
const shortened = (text: string): string => {
  const line = text.replace(/\s+/gu, ' ').trim();
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
};

/** The source of the notice of one sighting: a kind, and for a wait the wait itself, so "Got it" is for that wait only. */
export const drivenRef = (sighting: Pick<DrivenSighting, 'kind' | 'since' | 'turn'>): string => {
  const at = instantMs(sighting.since);
  const turn = sighting.turn === undefined ? '' : `.t${sighting.turn}`;
  return `warden-driven-seen.${sighting.kind}${at === undefined ? '' : `.${at.toString(36)}`}${turn}`;
};

/** The key of an open notice of this file (`f.<ferret>.warden-driven-seen.<kind>…`), to find them again. */
export const DRIVEN_SEEN_KEY = /^f\.[A-Za-z0-9_-]+\.warden-driven-seen\./u;

const atWords = (iso: string | undefined): string | undefined => {
  const ms = instantMs(iso);
  return ms === undefined ? undefined : pacificOf(ms);
};

/** A name kept to `max` characters, so a long callsign cannot push a title past its cap or the first line of why past its own. */
const clipName = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** What a notice says, in plain words: who stands still, on what or whom it waits, since when, and one thing to do. */
export function drivenWords(
  sighting: DrivenSighting,
  name: string | undefined,
): { readonly subject: string; readonly why: string; readonly context: string; readonly howToResolve: string } {
  const given = name === undefined || name === '' ? undefined : name;
  const who = given ?? 'A ferret you drive';
  const it = given ?? 'it';
  const since = atWords(sighting.since);
  const until = atWords(sighting.until);
  const untouched = 'The Warden pressed no key and started, stopped and moved nothing.';
  if (sighting.kind === 'peer_wait_unanswerable') {
    const peer = clipName(sighting.peer ?? 'another ferret', 40);
    return {
      // The title is short (at most fifty characters): the names, and the sentence of what happened, are the first line of why.
      subject: `${clipName(who, 22)} waits for ${sighting.peerKnown === true ? 'an ended' : 'a missing'} ferret`,
      why: [
        sighting.peerKnown === true
          ? `${clipName(who, 40)} waits for ${peer}, and ${peer} has ended.`
          : `${clipName(who, 40)} waits for ${peer}, and there is no such ferret any more.`,
        [since === undefined ? '' : `Since ${since}.`, `No answer will come from ${peer}.`].filter(Boolean).join(' '),
      ].join('\n'),
      context: untouched,
      howToResolve: `Tell ${it} in its chat to go on without the answer, or whom to ask.`,
    };
  }
  if (sighting.kind === 'agent_frozen') {
    const seen = atWords(sighting.lastSeen);
    return {
      subject: `${clipName(who, 22)} shows no sign of life`,
      why: [
        seen === undefined
          ? `${clipName(who, 40)} has shown no sign of life for a long while.`
          : `${clipName(who, 40)} has shown no sign of life since ${seen}.`,
        'No new work, no counter moving and no program of its own running.',
      ].join('\n'),
      context: untouched,
      howToResolve: `Open it and look. If it hangs, press Esc there, or restart it from its page. This leaves the list when it moves.`,
    };
  }
  if (sighting.kind === 'declared_wait_overdue') {
    return {
      subject: `${clipName(who, 22)} waits past its own time`,
      why: [
        `${clipName(who, 40)} still waits, past its own time.`,
        [
          sighting.condition === undefined ? '' : `It waits for: "${sighting.condition}".`,
          until === undefined
            ? since === undefined
              ? 'Nothing woke it.'
              : `It has waited since ${since}, and nothing woke it.`
            : `It said until ${until}, and nothing woke it.`,
        ]
          .filter(Boolean)
          .join(' '),
      ].join('\n'),
      context: untouched,
      howToResolve: `Tell ${it} in its chat to go on. If the wait is still right, press Got it.`,
    };
  }
  return {
    subject: `Cannot see if ${given === undefined ? 'a ferret you drive' : clipName(given, 22)} moves`,
    why: 'It shows as working, but the last looks saw nothing of it.',
    context: untouched,
    howToResolve:
      sighting.turn === undefined
        ? 'Open it. If it moves, there is nothing to do. If it stands still, restart it from its page.'
        : 'Open it. If it moves, press Got it: that holds for this stretch of work, and a later one is told again. If it stands still, restart it from its page.',
  };
}

/** What telling needs: the owner's board, the clean-up list, and a ferret's name. */
export interface DrivenTellPorts {
  /** `none` when no notice stands, `open` when one does, `dismissed` when the owner closed it (it is not raised again). */
  readonly standing: (sessionId: string, sourceRef: string) => Promise<'open' | 'dismissed' | 'none'>;
  /** Whether the board took it: a refusal is `false`, and counts as nothing told. */
  readonly raise: (
    sessionId: string,
    notice: {
      readonly sourceRef: string;
      readonly subject: string;
      readonly why: string;
      readonly context: string;
      readonly howToResolve: string;
    },
  ) => Promise<boolean>;
  /** Every open notice, with its raise key. */
  readonly open: () => Promise<readonly { readonly id: string; readonly key: string }[]>;
  readonly close: (ids: readonly string[]) => Promise<void>;
  readonly nameOf: (sessionId: string) => Promise<string | undefined>;
  /** The vault's mask over one text. The ferret's own words pass through it BEFORE they are cut; a mask that fails drops those words. */
  readonly mask: (text: string) => Promise<string>;
}

/** The sighting with the ferret's own words masked, THEN cut to a line. A mask that fails leaves those words out: nothing unmasked is told. */
async function masked(ports: Pick<DrivenTellPorts, 'mask'>, sighting: DrivenSighting): Promise<DrivenSighting> {
  if (sighting.condition === undefined) return sighting;
  const { condition, ...rest } = sighting;
  const words = await ports.mask(condition).then(
    text => shortened(text),
    () => undefined,
  );
  return words === undefined || words === '' ? rest : { ...rest, condition: words };
}

/**
 * Tell what was seen, and close what is no longer seen. One notice per ferret and wait; a standing one is only worded again in
 * place; a dismissed one is left dismissed (for that wait). Returns how many were really raised, and closed.
 */
export async function tellDriven(
  ports: DrivenTellPorts,
  sightings: readonly DrivenSighting[],
): Promise<{ readonly raised: number; readonly closed: number }> {
  let raised = 0;
  for (const told of sightings) {
    const sourceRef = drivenRef(told);
    if ((await ports.standing(told.sessionId, sourceRef)) === 'dismissed') continue;
    const sighting = await masked(ports, told);
    const words = drivenWords(sighting, await ports.nameOf(sighting.sessionId));
    if (await ports.raise(sighting.sessionId, { sourceRef, ...words })) raised += 1;
  }
  // A notice of ours whose ferret and wait are not seen now is over.
  const seen = new Set(sightings.map(sighting => `f.${sighting.sessionId}.${drivenRef(sighting)}`));
  const over = (await ports.open()).filter(notice => DRIVEN_SEEN_KEY.test(notice.key) && !seen.has(notice.key));
  if (over.length > 0) await ports.close(over.map(notice => notice.id));
  return { raised, closed: over.length };
}
