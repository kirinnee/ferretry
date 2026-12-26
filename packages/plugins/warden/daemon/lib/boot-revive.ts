import type { BootRecoveryRow } from '../../contract/boot-recovery.ts';
import type { WardenRevivePorts, WardenResumeOutcome } from './revive-service.ts';
import { classifyEnd, type ReviveSubject } from './revive.ts';
import { judgeCauses, type RebootRead } from './reboot.ts';
import { WARDEN_LABEL, type WardenSessionView } from './types.ts';

export interface BootRecovery {
  owed(): Promise<readonly BootRecoveryRow[]>;
  close(row: BootRecoveryRow): Promise<void>;
  change(row: BootRecoveryRow, phase: BootRecoveryRow['phase'], word?: BootRecoveryRow['word']): Promise<boolean>;
  reopen?(row: BootRecoveryRow): Promise<boolean>;
}

interface BootHold {
  readonly reason: string;
  readonly settled?: true;
}

const DAY_MS = 24 * 60 * 60_000;
const SWITCH_UNREADABLE = 'the Auto-resume switch could not be read, so nothing is started yet; the Warden looks again';
const UNCERTAIN = 'Warden was starting it when the daemon stopped, and cannot tell whether it did';

/** Owed -> starting -> settled, or owed/starting -> telling -> settled. Never erase an unsettled outcome. */
export class BootRevive {
  private faultSaid = false;

  constructor(private readonly ports: WardenRevivePorts) {}

  async rows(): Promise<readonly BootRecoveryRow[]> {
    try {
      return (await this.ports.recovery?.owed()) ?? [];
    } catch {
      if (!this.faultSaid) {
        this.faultSaid = true;
        this.ports.journal.record('fleet.warden_boot_recovery_unreadable', {});
        await this.ports.recoveryFault?.().catch(() => undefined);
      }
      return [];
    }
  }

  async close(row: BootRecoveryRow): Promise<void> {
    await this.ports.recovery?.close(row);
  }

  /** The sweep snapshot cannot judge rows that arrived after it. Always ask Ferrets itself. */
  private async current(row: BootRecoveryRow): Promise<WardenSessionView | undefined> {
    const view = await this.ports.current?.(row.ferret);
    if (view === undefined) throw new Error('ferret could not be read');
    if (view === 'gone' || view.state.status !== 'failed') {
      await this.close(row);
      return undefined;
    }
    return view;
  }

  private async evidence(row: BootRecoveryRow, mark?: () => Promise<void>): Promise<string | false | undefined> {
    const read = await this.ports.boot?.causes(row.ferret).catch((): RebootRead => ({ kind: 'unavailable' }));
    const last = read?.kind === 'read' ? read.causes.at(-1) : undefined;
    if (
      last?.act === 'stop' ||
      (row.phase === 'owed' && last?.at !== undefined && Date.parse(last.at) > Date.parse(row.askedAt))
    ) {
      await mark?.();
      await this.close(row);
      return false;
    }
    const verdict = judgeCauses(
      read ?? { kind: 'unavailable' },
      await this.ports.boot?.bootId().catch(() => undefined),
    );
    return verdict.kind === 'held' ? verdict.why : undefined;
  }

  /** The fixed notice is on disk before the teller/outbox is touched. Its key is independent of any earlier hold. */
  private async tell(row: BootRecoveryRow, mark?: () => Promise<void>): Promise<void> {
    if (row.word === undefined) throw new Error('boot recovery telling row has no word');
    if (this.ports.lead === undefined) return;
    const outcome = await this.ports.lead({
      sessionId: row.ferret,
      causeKey: `${row.ferret}@${row.token}@${row.word.key}`,
      cause: {
        kind: 'died',
        dying: 'was running when the machine restarted',
        // The token identifies this incident. Handoff time is not the death time the teller reconciles.
        outcome: { status: 'left', why: { code: 'refused', reason: row.word.reason } },
        // The row's own word says the last start is not known: it is told by that word, never by the sentence.
        ...(row.word.key === 'uncertain' || row.word.key === 'expired' ? { doubt: 'start_unknown' as const } : {}),
      },
    });
    if (outcome !== 'unsent') {
      await mark?.();
      await this.close(row);
    }
  }

  /**
   * The Auto-resume switch could not be read, so nothing starts and the row stays owed (it is tried again every look). The lead is
   * told once for the row, never an owner card each: the row is not closed, so the key only keeps the word from being said twice.
   */
  async switchUnreadable(row: BootRecoveryRow): Promise<void> {
    await this.ports.lead?.({
      sessionId: row.ferret,
      causeKey: `${row.ferret}@${row.token}@switch-unreadable`,
      cause: {
        kind: 'died',
        dying: 'was running when the machine restarted',
        outcome: { status: 'left', why: { code: 'refused', reason: SWITCH_UNREADABLE } },
      },
      // For the lead alone: a ferret with no live lead (after a restart nearly all) must not become an owner item for a thing that goes on
      // by itself. BOTH flags: ownerFallback false is what keeps diedNeedsDecision (the stop ladder's check) from opening a stop for it.
      ownerFallback: false,
      leadOnly: true,
    });
  }

  async end(row: BootRecoveryRow, key: string, reason: string, mark?: () => Promise<void>): Promise<void> {
    const word = { key, reason };
    if (await this.ports.recovery?.change(row, 'telling', word))
      await this.tell({ ...row, phase: 'telling', word }, mark);
  }

  /** Settle durable outcomes before launch policy; return only obligations still eligible for judgement. */
  async settle(
    rows: readonly BootRecoveryRow[],
    nowMs: number,
    settled?: (id: string, diedAt: string) => Promise<void>,
  ): Promise<readonly ReviveSubject[]> {
    const subjects: ReviveSubject[] = [];
    for (const row of rows) {
      let unread = true;
      try {
        const view = await this.current(row);
        if (view === undefined) continue;
        const events = await this.ports.events.read(row.ferret);
        if (events.length === 0) throw new Error('ferret end could not be read');
        const end = classifyEnd(view.state.status, events);
        unread = false;
        const mark = async (): Promise<void> => {
          if (end.kind === 'revive' && Date.parse(end.diedAt) <= Date.parse(row.askedAt))
            await settled?.(row.ferret, end.diedAt);
        };
        if ((await this.evidence(row, mark)) === false) continue;
        if (row.phase === 'telling') {
          await this.tell(row, mark);
          continue;
        }
        if (row.phase === 'starting') {
          await this.end(row, 'uncertain', UNCERTAIN, mark);
          continue;
        }
        if (
          view.config.label?.trim() === WARDEN_LABEL ||
          view.config.wardenLineage === true ||
          view.config.credentialRevoked === true
        ) {
          await this.close(row);
          continue;
        }
        if (end.kind !== 'revive' || Date.parse(end.diedAt) > Date.parse(row.askedAt)) {
          await mark();
          await this.close(row);
          continue;
        }
        if (nowMs - Date.parse(row.askedAt) >= DAY_MS) {
          await this.end(row, 'expired', 'its boot recovery waited 24 hours', mark);
          continue;
        }
        subjects.push({
          id: row.ferret,
          mode: view.config.mode,
          cause: { kind: 'reboot' },
          diedAt: end.diedAt,
          recovery: row,
          ...(view.config.agent === undefined ? {} : { login: view.config.agent }),
          ...(view.config.parent === undefined ? {} : { parent: view.config.parent }),
        });
      } catch {
        if (unread && nowMs - Date.parse(row.askedAt) >= DAY_MS)
          await (row.phase === 'telling'
            ? this.tell(row)
            : this.end(row, 'expired', 'it could not be read for 24 hours')
          ).catch(() => undefined);
      }
    }
    return subjects;
  }

  async guard(subject: ReviveSubject, spend: () => Promise<string | undefined>): Promise<BootHold | undefined> {
    const row = handoff(subject);
    const switched = await this.ports.autoResume().catch(() => undefined);
    if (switched !== true) {
      if (switched === false) await this.close(row);
      return { reason: 'Auto-resume is off or unreadable', settled: true };
    }
    const held = await spend();
    if (held !== undefined) return { reason: held };
    return await this.check(subject);
  }

  /** Check again after focus/task reads. The switch is the last read before saving starting. */
  async start(subject: ReviveSubject, beforeStarting: () => Promise<void>): Promise<BootHold | undefined> {
    const row = handoff(subject);
    const held = await this.check(subject);
    if (held !== undefined) return held;
    if (this.ports.startsHeld?.() && this.ports.startsCpuOnly?.() !== true)
      return { reason: this.ports.startsHeldWhy?.() ?? 'machine load holds starts' };
    await beforeStarting();
    const switched = await this.ports.autoResume().catch(() => undefined);
    if (switched !== true) {
      if (switched === false) await this.close(row);
      return { reason: 'Auto-resume is off or unreadable', settled: true };
    }
    return (await this.ports.recovery?.change(row, 'starting'))
      ? undefined
      : { reason: 'its boot handoff changed', settled: true };
  }

  private async check(subject: ReviveSubject): Promise<BootHold | undefined> {
    try {
      const row = handoff(subject);
      if ((await this.current(row)) === undefined)
        return { reason: 'its end changed after the revive was planned', settled: true };
      const evidence = await this.evidence(row);
      if (evidence === false) return { reason: 'somebody started or stopped it after the boot handoff', settled: true };
      if (evidence !== undefined) {
        await this.end(row, 'cause', evidence);
        return { reason: evidence, settled: true };
      }
      const events = await this.ports.events.read(row.ferret);
      if (events.length === 0) throw new Error('ferret end could not be read');
      const end = classifyEnd('failed', events);
      if (end.kind !== 'revive' || end.diedAt !== subject.diedAt) {
        await this.close(row);
        return { reason: 'its end changed after the revive was planned', settled: true };
      }
      const held =
        this.ports.ownerHold === undefined
          ? 'whether a person or question holds it could not be checked'
          : await this.ports
              .ownerHold(row.ferret)
              .catch(() => 'whether a person or question holds it could not be checked');
      return held === undefined ? undefined : { reason: held };
    } catch {
      return { reason: 'its current end could not be read', settled: true };
    }
  }

  /** A start refused at the call because the internet went: nothing started, so the row is owed again. */
  async reopen(subject: ReviveSubject): Promise<void> {
    await this.ports.recovery?.reopen?.(handoff(subject));
  }

  async finish(subject: ReviveSubject, outcome: WardenResumeOutcome): Promise<void> {
    const row = handoff(subject);
    if (outcome.ok) await this.close(row);
    else await this.end(row, 'launch-refused', `its start was refused: ${outcome.reason}`);
  }
}

function handoff(subject: ReviveSubject): BootRecoveryRow {
  if (subject.recovery === undefined) throw new Error('boot recovery has no handoff');
  return subject.recovery;
}
