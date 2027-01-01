import type { MachineHold, MachineStrain } from '@ferretry/kernel/contract';
import type { ListedNoticesStore, MachineAgendaPort, MachineRaise } from './machine-notices.ts';

/** Pressure must stand this long, look after look, before the owner hears of it: a spike is not an episode. */
export const MACHINE_PRESSURE_START_AFTER_MS = 5 * 60_000;
/** Pressure must stay gone this long before the item closes, so a dip in the middle is the same episode, not a second item. */
export const MACHINE_PRESSURE_END_AFTER_MS = 2 * 60_000;
/** Holds the id of the episode in progress (as the one "listed member"), so a restart finds the same episode and the same item. */
export const MACHINE_PRESSURE_INDEX = 'warden:machine-pressure';

/** Kept beside the episode id: the episode named the disk, so an unreadable disk can never end it. */
const DISK_MARK = 'disk';
const GIB = 1024 ** 3;
/** A reading must move this many points (or 0.5 GiB of Ferretry's memory, or 2 GiB of the disk) before the item is re-worded: a wobble writes nothing. */
const REWORD_POINTS = 2;
const REWORD_DISK_GIB = 2;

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

/** Who waits for the room, and which ferret uses the most memory (`start-line-facts.ts`). */
export interface PressureCrowd {
  readonly waiting: number;
  readonly most?: { readonly name: string; readonly bytes: number };
}

interface Reading {
  /** How many ferrets wait to start, while starts are held. */
  readonly waits: number;
  readonly most?: string;
  readonly disk?: number;
  /** The disk in GiB, while it holds starts: free, and wanted before they go on. */
  readonly diskRoom?: { readonly free: number; readonly want: number };
  readonly memory?: number;
  readonly daemon?: number;
  readonly holdStarts: boolean;
  readonly shedOptional: boolean;
}

const usedPoints = (free: number): number => Math.round((1 - free) * 100);
const freePoints = (free: number): number => 100 - usedPoints(free);

function readingOf(hold: MachineHold, strain: MachineStrain, crowd: PressureCrowd): Reading {
  const { most } = crowd;
  return {
    waits: hold.holdStarts ? crowd.waiting : 0,
    ...(most === undefined ? {} : { most: `${most.name} uses the most: ${(most.bytes / GIB).toFixed(1)} GiB.` }),
    ...(strain.disk === undefined ? {} : { disk: strain.disk }),
    ...(hold.disk === undefined
      ? {}
      : { diskRoom: { free: hold.disk.freeBytes / GIB, want: hold.disk.wantBytes / GIB } }),
    ...(strain.memory === undefined ? {} : { memory: strain.memory }),
    ...(strain.daemonMemoryBytes === undefined ? {} : { daemon: strain.daemonMemoryBytes / GIB }),
    holdStarts: hold.holdStarts,
    shedOptional: hold.shedOptional,
  };
}

function moved(before: Reading, now: Reading): boolean {
  if (before.waits !== now.waits) return true;
  if (before.holdStarts !== now.holdStarts || before.shedOptional !== now.shedOptional) return true;
  if ((before.disk === undefined) !== (now.disk === undefined)) return true;
  if ((before.memory === undefined) !== (now.memory === undefined)) return true;
  if ((before.daemon === undefined) !== (now.daemon === undefined)) return true;
  return (
    (before.diskRoom !== undefined &&
      now.diskRoom !== undefined &&
      Math.abs(before.diskRoom.free - now.diskRoom.free) >= REWORD_DISK_GIB) ||
    (before.disk !== undefined &&
      now.disk !== undefined &&
      Math.abs(usedPoints(before.disk) - usedPoints(now.disk)) >= REWORD_POINTS) ||
    (before.memory !== undefined &&
      now.memory !== undefined &&
      Math.abs(usedPoints(before.memory) - usedPoints(now.memory)) >= REWORD_POINTS) ||
    (before.daemon !== undefined && now.daemon !== undefined && Math.abs(before.daemon - now.daemon) >= 0.5)
  );
}

/** The title: the one pressure that is set, or (several) that the machine is strained: at most 50 characters whatever is set. */
function titleOf(parts: readonly string[]): string {
  const only = parts.length === 1 ? parts[0] : undefined;
  if (only === undefined) return 'The machine is under strain';
  return only.charAt(0).toUpperCase() + only.slice(1);
}

/** The owner's words, from what the guard itself holds right now: what is full, what Ferretry did, what a person can do. */
function wordsOf(now: Reading): MachineRaise {
  const lines: string[] = [];
  const remedies: string[] = [];
  const titles: string[] = [];
  if (now.disk !== undefined) {
    titles.push('the disk is nearly full');
    const room = now.diskRoom;
    lines.push(
      `Disk: ${usedPoints(now.disk)}% full (${freePoints(now.disk)}% free).${
        room === undefined
          ? ''
          : ` ${room.free.toFixed(1)} GB are free, new automatic ferrets wait for ${room.want.toFixed(1)} GB.`
      }`,
    );
    remedies.push('Free disk space: delete old worktrees, caches and build output you do not need.');
  }
  if (now.memory !== undefined) {
    titles.push('the machine is low on memory');
    const most = now.most === undefined ? '' : ` ${now.most}`;
    lines.push(`Memory: ${usedPoints(now.memory)}% in use (${freePoints(now.memory)}% free).${most}`);
    remedies.push('Free memory: close programs, or stop ferrets you do not need.');
  }
  if (now.daemon !== undefined) {
    titles.push('Ferretry is using a lot of memory');
    lines.push(`Ferretry itself: ${now.daemon.toFixed(1)} GiB in use.`);
    remedies.push('Reduce what Ferretry holds: stop ferrets you do not need.');
  }
  const waits = now.waits === 0 ? '' : `: ${String(now.waits)} ${now.waits === 1 ? 'waits' : 'wait'}`;
  const did = now.holdStarts
    ? `Ferretry is holding new automatic ferret starts${waits}. Free some room to get them going.`
    : 'New automatic starts are still allowed. Free some room before they stop.';
  const context = [
    now.holdStarts ? 'A ferret you start yourself still goes through.' : undefined,
    now.shedOptional ? 'Warden paused its extra checks.' : undefined,
    'Ferrets that are already running are left alone.',
  ].filter((line): line is string => line !== undefined);
  return {
    title: titleOf(titles),
    subject: lines.join('\n'),
    why: did,
    context: context.join('\n'),
    howToResolve: `${remedies.join(' ')} This notice closes by itself when the pressure ends.`,
    notice: true,
    needsOwner: true,
  };
}

/**
 * ONE quiet owner item per pressure episode (disk or memory that LASTS): raised once the pressure has stood for
 * {@link MACHINE_PRESSURE_START_AFTER_MS}, re-worded in place while it changes, closed once it has stayed gone for
 * {@link MACHINE_PRESSURE_END_AFTER_MS}. The key is the episode, remembered across a restart; an item the owner closed
 * is not raised again for that episode (a missed notice is acceptable, a duplicate is not). A missing reading proves
 * nothing either way (an unreadable disk neither ends an episode that named the disk nor restarts its hold time). Looks run one at a time, and a failed write is retried at the next look.
 */
export class MachinePressureNotice {
  private tail: Promise<unknown> = Promise.resolve();
  private loaded = false;
  private episode: string | undefined;
  /** The episode named the disk at some look (kept with the episode id, so a restart knows it too). */
  private episodeDisk = false;
  private pendingSince: number | undefined;
  private pendingDisk = false;
  private clearSince: number | undefined;
  private written: Reading | undefined;

  constructor(private readonly ports: MachinePressurePorts) {}

  sync(
    hold: MachineHold | undefined,
    strain: MachineStrain | undefined,
    crowd: PressureCrowd = { waiting: 0 },
  ): Promise<void> {
    const look = this.tail.catch(() => undefined).then(() => this.look(hold, strain, crowd));
    this.tail = look;
    return look;
  }

  private async look(
    hold: MachineHold | undefined,
    strain: MachineStrain | undefined,
    crowd: PressureCrowd,
  ): Promise<void> {
    if (hold === undefined || strain === undefined) return;
    if (!this.loaded) {
      const members = await this.ports.index.read(MACHINE_PRESSURE_INDEX);
      this.episode = [...members].find(member => member !== DISK_MARK);
      this.episodeDisk = members.has(DISK_MARK);
      this.loaded = true;
    }
    if (hold.reason === 'unknown') {
      this.pendingSince = undefined;
      this.pendingDisk = false;
      this.clearSince = undefined;
      return;
    }
    const now = this.ports.nowMs();
    const strained = strain.disk !== undefined || strain.memory !== undefined || strain.daemonMemoryBytes !== undefined;
    if (strained) {
      this.clearSince = undefined;
      await this.strained(readingOf(hold, strain, crowd), strain.diskUnread === true, now);
    } else if (strain.diskUnread === true && (this.episode === undefined ? this.pendingDisk : this.episodeDisk)) {
      // The disk was part of this pressure and cannot be read now: that is no proof it ended, and it must not restart the hold time.
      return;
    } else {
      this.pendingSince = undefined;
      this.pendingDisk = false;
      await this.ended(now);
    }
  }

  private async strained(seen: Reading, diskUnread: boolean, now: number): Promise<void> {
    // An unread disk keeps what was last said about it, so the item neither drops the disk line nor is re-worded for it.
    const reading =
      diskUnread && seen.disk === undefined && this.written?.disk !== undefined
        ? { ...seen, disk: this.written.disk }
        : seen;
    if (this.episode === undefined) {
      this.pendingSince ??= now;
      this.pendingDisk ||= seen.disk !== undefined;
      if (now - this.pendingSince < MACHINE_PRESSURE_START_AFTER_MS) return;
      const id = `p${Math.floor(this.pendingSince).toString(36)}`;
      await this.ports.index.write(MACHINE_PRESSURE_INDEX, this.pendingDisk ? [id, DISK_MARK] : [id]);
      this.episode = id;
      this.episodeDisk = this.pendingDisk;
    } else if (seen.disk !== undefined && !this.episodeDisk) {
      await this.ports.index.write(MACHINE_PRESSURE_INDEX, [this.episode, DISK_MARK]);
      this.episodeDisk = true;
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
    this.episodeDisk = false;
    this.written = undefined;
    this.clearSince = undefined;
  }
}
