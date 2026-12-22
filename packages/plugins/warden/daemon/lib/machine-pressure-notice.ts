import type { MachineHold, MachineStrain } from '@ferretry/kernel/contract';
import type { ListedNoticesStore, MachineAgendaPort, MachineRaise } from './machine-notices.ts';

/** Pressure must stand this long, look after look, before the owner hears of it: a spike is not an episode. */
export const MACHINE_PRESSURE_START_AFTER_MS = 5 * 60_000;
/** Pressure must stay gone this long before the item closes, so a dip in the middle is the same episode, not a second item. */
export const MACHINE_PRESSURE_END_AFTER_MS = 2 * 60_000;
/** Holds the id of the episode in progress (as the one "listed member"), so a restart finds the same episode and the same item. */
export const MACHINE_PRESSURE_INDEX = 'warden:machine-pressure';

const GIB = 1024 ** 3;
/** A reading must move this many points (or 0.5 GiB) before the item is re-worded: a wobble writes nothing. */
const REWORD_POINTS = 2;

/** The item's own key: one per episode, so a closed item never comes back for the same episode. */
const pressureRef = (episode: string): string => `warden:pressure:${episode}`;

export interface MachinePressurePorts {
  readonly notices: MachineAgendaPort;
  /** Keeps the episode id across a restart. */
  readonly index: ListedNoticesStore;
  /** Whether the Warden is on. Asked in the step right before a raise, never earlier. */
  readonly armed: () => Promise<boolean>;
  readonly nowMs: () => number;
}

interface Reading {
  readonly disk?: number;
  readonly memory?: number;
  readonly daemon?: number;
  readonly holdStarts: boolean;
  readonly shedOptional: boolean;
}

const usedPoints = (free: number): number => Math.round((1 - free) * 100);
const freePoints = (free: number): number => Math.round(free * 100);

function readingOf(hold: MachineHold, strain: MachineStrain): Reading {
  return {
    ...(strain.disk === undefined ? {} : { disk: strain.disk }),
    ...(strain.memory === undefined ? {} : { memory: strain.memory }),
    ...(strain.daemonMemoryBytes === undefined ? {} : { daemon: strain.daemonMemoryBytes / GIB }),
    holdStarts: hold.holdStarts,
    shedOptional: hold.shedOptional,
  };
}

function moved(before: Reading, now: Reading): boolean {
  if (before.holdStarts !== now.holdStarts || before.shedOptional !== now.shedOptional) return true;
  if ((before.disk === undefined) !== (now.disk === undefined)) return true;
  if ((before.memory === undefined) !== (now.memory === undefined)) return true;
  if ((before.daemon === undefined) !== (now.daemon === undefined)) return true;
  return (
    (before.disk !== undefined &&
      now.disk !== undefined &&
      Math.abs(usedPoints(before.disk) - usedPoints(now.disk)) >= REWORD_POINTS) ||
    (before.memory !== undefined &&
      now.memory !== undefined &&
      Math.abs(usedPoints(before.memory) - usedPoints(now.memory)) >= REWORD_POINTS) ||
    (before.daemon !== undefined && now.daemon !== undefined && Math.abs(before.daemon - now.daemon) >= 0.5)
  );
}

/** The owner's words, from what the guard itself holds right now: what is full, what Ferretry did, what a person can do. */
function wordsOf(now: Reading): MachineRaise {
  const lines: string[] = [];
  const remedies: string[] = [];
  const titles: string[] = [];
  if (now.disk !== undefined) {
    titles.push('The disk is nearly full');
    lines.push(`Disk: ${usedPoints(now.disk)}% full (${freePoints(now.disk)}% free).`);
    remedies.push('Free disk space: delete old worktrees, caches and build output you do not need.');
  }
  if (now.memory !== undefined) {
    titles.push('The machine is low on memory');
    lines.push(`Memory: ${usedPoints(now.memory)}% in use (${freePoints(now.memory)}% free).`);
    remedies.push('Free memory: close programs, or stop ferrets you do not need.');
  }
  if (now.daemon !== undefined) {
    titles.push('Ferretry is using a lot of memory');
    lines.push(`Ferretry itself: ${now.daemon.toFixed(1)} GiB in use.`);
    remedies.push('Reduce what Ferretry holds: stop ferrets you do not need.');
  }
  const did = now.holdStarts ? 'Ferretry is holding new ferret starts' : 'Ferretry has not held any ferret starts';
  const shed = now.shedOptional ? " and has paused Warden's optional investigations" : '';
  return {
    title: titles.length === 1 ? (titles[0] as string) : 'The machine is short on disk and memory',
    subject: lines.join(' '),
    why: `${did}${shed}. Ferrets that are already running are left alone.`,
    howToResolve: `${remedies.join(' ')} This notice closes by itself when the pressure ends.`,
    notice: true,
  };
}

/**
 * ONE quiet owner item per pressure episode (disk or memory that LASTS): raised once the pressure has stood for
 * {@link MACHINE_PRESSURE_START_AFTER_MS}, re-worded in place while it changes, closed once it has stayed gone for
 * {@link MACHINE_PRESSURE_END_AFTER_MS}. The key is the episode, remembered across a restart; an item the owner closed
 * is not raised again for that episode (a missed notice is acceptable, a duplicate is not). A missing reading proves
 * nothing either way. Looks run one at a time, and a failed write is retried at the next look.
 */
export class MachinePressureNotice {
  private tail: Promise<unknown> = Promise.resolve();
  private loaded = false;
  private episode: string | undefined;
  private pendingSince: number | undefined;
  private clearSince: number | undefined;
  private written: Reading | undefined;

  constructor(private readonly ports: MachinePressurePorts) {}

  sync(hold: MachineHold | undefined, strain: MachineStrain | undefined): Promise<void> {
    const look = this.tail.catch(() => undefined).then(() => this.look(hold, strain));
    this.tail = look;
    return look;
  }

  private async look(hold: MachineHold | undefined, strain: MachineStrain | undefined): Promise<void> {
    if (hold === undefined || strain === undefined) return;
    if (!this.loaded) {
      [this.episode] = [...(await this.ports.index.read(MACHINE_PRESSURE_INDEX))];
      this.loaded = true;
    }
    if (hold.reason === 'unknown') {
      this.pendingSince = undefined;
      this.clearSince = undefined;
      return;
    }
    const now = this.ports.nowMs();
    const strained = strain.disk !== undefined || strain.memory !== undefined || strain.daemonMemoryBytes !== undefined;
    if (strained) {
      this.clearSince = undefined;
      await this.strained(readingOf(hold, strain), now);
    } else {
      this.pendingSince = undefined;
      await this.ended(now);
    }
  }

  private async strained(reading: Reading, now: number): Promise<void> {
    if (this.episode === undefined) {
      this.pendingSince ??= now;
      if (now - this.pendingSince < MACHINE_PRESSURE_START_AFTER_MS) return;
      const id = `p${Math.floor(this.pendingSince).toString(36)}`;
      await this.ports.index.write(MACHINE_PRESSURE_INDEX, [id]);
      this.episode = id;
    }
    if (this.written !== undefined && !moved(this.written, reading)) return;
    // The last step before the raise: the Warden is on, asked after every other wait.
    if (!(await this.ports.armed())) return;
    await this.ports.notices.raiseOrUpdate(pressureRef(this.episode), wordsOf(reading), [this.episode]);
    this.written = reading;
  }

  private async ended(now: number): Promise<void> {
    if (this.episode === undefined) return;
    this.clearSince ??= now;
    if (now - this.clearSince < MACHINE_PRESSURE_END_AFTER_MS) return;
    await this.ports.notices.resolve(pressureRef(this.episode), 'The pressure on this machine has ended.');
    await this.ports.index.forget(MACHINE_PRESSURE_INDEX);
    this.episode = undefined;
    this.written = undefined;
    this.clearSince = undefined;
  }
}
