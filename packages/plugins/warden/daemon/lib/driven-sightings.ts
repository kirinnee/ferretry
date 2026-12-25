/**
 * WHAT THE WARDEN SEES AND SAYS ABOUT A FERRET THE OWNER DRIVES — and never does anything about.
 *
 * `detectAnomalies` leaves a driven ferret out whole, because its anomalies lead to an investigation that may restart or stop a
 * ferret, and a driven ferret is the owner's. This file is the other half (owner decision 2026-12-24, "everything runs, except the
 * idle family"): the same detector run over the driven ferrets, kept to the kinds the ONE table (`interactive-gate.ts`) lets run
 * for a driven ferret, and turned into ONE owner notice per ferret and kind. No key is pressed, no ferret is started, stopped or
 * moved, no investigation is raised: it is SEE and TELL, nothing else.
 *
 * The table is the only rule: a kind runs here exactly when the row it belongs to says `runs`, so no `mode` check of its own sits
 * here, and a row that is turned later (a ferret that shows no sign of life, circles) is told by the same code.
 *
 * A notice leaves by itself: each look closes the notices of a sighting that is gone (the ferret moved, was started again, or ended).
 * One the owner dismissed is not raised again.
 */
import type { CheckId } from './interactive-gate.ts';
import { drivenMayRun, isDriven } from './interactive-gate.ts';
import { detectAnomalies, type WardenAnomaly, type WardenAnomalyKind, type WardenDetectOptions } from './detect.ts';
import type { WardenSessionView } from './types.ts';

/** The row of the table each kind of anomaly belongs to. A kind with no row is never told for a driven ferret. */
const ROW_OF_KIND: Readonly<Partial<Record<WardenAnomalyKind, CheckId>>> = {
  dead_monitor: 'dead-monitor-waits-wreckage',
  declared_wait_overdue: 'dead-monitor-waits-wreckage',
  peer_wait_unanswerable: 'dead-monitor-waits-wreckage',
  abandoned_wreckage: 'dead-monitor-waits-wreckage',
  agent_frozen: 'no-sign-of-life',
  sus_thinking: 'circles-cut-internet',
  sus_subprocess: 'circles-cut-internet',
  quota_reset_passed: 'go-on-at-reset',
  // `unattended_question` is the idle family and has no row on purpose: a driven ferret may idle.
};

/** One thing seen about a driven ferret. */
export interface DrivenSighting {
  readonly sessionId: string;
  readonly kind: WardenAnomalyKind;
  readonly status: WardenAnomaly['status'];
  readonly detail: string;
  readonly since?: string;
}

/**
 * What the Warden sees about the ferrets the owner drives, for the kinds the table lets run. Pure. An autonomous ferret is never
 * in the answer (its anomalies are `detectAnomalies`' own).
 */
export function drivenSightings(
  sessions: readonly WardenSessionView[],
  nowMs: number,
  options: WardenDetectOptions,
  known: readonly WardenSessionView[] = sessions,
): readonly DrivenSighting[] {
  const driven = sessions.filter(view => isDriven(view.config.mode));
  // The detector leaves an owner's terminal out whole; it is asked as if the ferret were autonomous, then cut to the table's rows.
  const asked = driven.map((view): WardenSessionView => ({ ...view, config: { ...view.config, mode: 'auto' } }));
  const wide = known.map(
    (view): WardenSessionView =>
      isDriven(view.config.mode) ? { ...view, config: { ...view.config, mode: 'auto' } } : view,
  );
  return detectAnomalies(asked, nowMs, options, wide)
    .anomalies.filter(anomaly => {
      const row = ROW_OF_KIND[anomaly.kind];
      return row !== undefined && drivenMayRun(row, 'interactive');
    })
    .map(anomaly => ({
      sessionId: anomaly.sessionId,
      kind: anomaly.kind,
      status: anomaly.status,
      detail: anomaly.detail,
      ...(anomaly.since === undefined ? {} : { since: anomaly.since }),
    }));
}

/** The source of every notice of this file; the kind follows. A notice is one per ferret and kind. */
const DRIVEN_SEEN_REF = 'warden-driven-seen';

/** The source of the notice of one kind. */
export const drivenRef = (kind: WardenAnomalyKind): string => `${DRIVEN_SEEN_REF}.${kind}`;

/** The key of an open notice of this file (`f.<ferret>.warden-driven-seen.<kind>`), to find them again. */
export const DRIVEN_SEEN_KEY = /^f\.[A-Za-z0-9_-]+\.warden-driven-seen\./u;

/** What a notice says. Plain words; the Warden touched nothing, and the notice says so. */
export function drivenWords(
  sighting: DrivenSighting,
  name: string | undefined,
): { readonly subject: string; readonly why: string; readonly context: string; readonly howToResolve: string } {
  const who = name === undefined || name === '' ? 'A ferret you drive' : name;
  const since = sighting.since === undefined ? '' : `Since ${sighting.since}.`;
  const untouched = 'The Warden pressed no key and started, stopped and moved nothing.';
  const words: Record<string, { subject: string; why: string; how: string }> = {
    dead_monitor: {
      subject: `${who}: nothing is watching its turn`,
      why: 'It shows as working, but the daemon holds no watcher for it, so a stall would go unseen.',
      how: 'Look at it. If it is not moving, restart it from its page; the watcher comes back with it.',
    },
    declared_wait_overdue: {
      subject: `${who}: it waited past its time`,
      why: 'It said what it is waiting for and until when. That time has passed and nothing woke it.',
      how: 'Look at it and tell it to go on, or stop it if the wait no longer matters.',
    },
    peer_wait_unanswerable: {
      subject: `${who}: it waits for a ferret that cannot answer`,
      why: 'The ferret it waits on has ended or is gone, so no reply will ever come.',
      how: 'Look at it and tell it to go on without that answer, or ask someone else.',
    },
    abandoned_wreckage: {
      subject: `${who}: it ended badly and nobody started it again`,
      why: 'Its last turn failed or stalled, and it was neither started again nor stopped.',
      how: 'Look at it, and start it again from its page if you still want it.',
    },
  };
  const row = words[sighting.kind] ?? {
    subject: `${who}: the Warden saw a problem`,
    why: sighting.detail,
    how: 'Look at it.',
  };
  return {
    subject: row.subject,
    why: row.why,
    context: [`${sighting.detail}.`, since, untouched].filter(part => part !== '').join(' '),
    howToResolve: row.how,
  };
}

/** What telling needs: the owner's board, the clean-up list, and a ferret's name. */
export interface DrivenTellPorts {
  /** `none` when no notice stands, `open` when one does, `dismissed` when the owner closed it (it is not raised again). */
  readonly standing: (sessionId: string, sourceRef: string) => Promise<'open' | 'dismissed' | 'none'>;
  readonly raise: (
    sessionId: string,
    notice: {
      readonly sourceRef: string;
      readonly subject: string;
      readonly why: string;
      readonly context: string;
      readonly howToResolve: string;
    },
  ) => Promise<unknown>;
  /** Every open notice, with its raise key. */
  readonly open: () => Promise<readonly { readonly id: string; readonly key: string }[]>;
  readonly close: (ids: readonly string[]) => Promise<void>;
  readonly nameOf: (sessionId: string) => Promise<string | undefined>;
}

/**
 * Tell what was seen, and close what is no longer seen. One notice per ferret and kind; a standing one is only worded again in
 * place; a dismissed one is left dismissed. Returns how many were raised and closed.
 */
export async function tellDriven(
  ports: DrivenTellPorts,
  sightings: readonly DrivenSighting[],
): Promise<{ readonly raised: number; readonly closed: number }> {
  let raised = 0;
  for (const sighting of sightings) {
    const sourceRef = drivenRef(sighting.kind);
    if ((await ports.standing(sighting.sessionId, sourceRef)) === 'dismissed') continue;
    const words = drivenWords(sighting, await ports.nameOf(sighting.sessionId));
    await ports.raise(sighting.sessionId, { sourceRef, ...words });
    raised += 1;
  }
  // A notice of ours whose ferret and kind are not seen now is over.
  const seen = new Set(sightings.map(sighting => `f.${sighting.sessionId}.${drivenRef(sighting.kind)}`));
  const over = (await ports.open()).filter(notice => DRIVEN_SEEN_KEY.test(notice.key) && !seen.has(notice.key));
  if (over.length > 0) await ports.close(over.map(notice => notice.id));
  return { raised, closed: over.length };
}
