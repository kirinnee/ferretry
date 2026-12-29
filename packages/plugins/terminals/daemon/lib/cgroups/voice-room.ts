import type { VoiceRoom } from '../../../contract/index.ts';
import type { VoiceLimits } from '../protocol/limits.ts';

/** What one group holds: all it is charged for, and of that what the kernel gives back when asked ({@link droppable}). */
export interface GroupUse {
  readonly currentBytes: number;
  readonly droppableBytes: number;
}

/** One reading of the memory voice shares. An absent field could not be read, and then it holds nothing back. */
export interface RoomReading {
  /** With a fence: the ferrets' slice, voice in it, and its soft edge as the kernel holds it (`null`: none). */
  readonly fleet?: GroupUse & { readonly softBytes: number | null };
  /** With a fence: voice's own slice. */
  readonly voice?: GroupUse;
  /** Without a fence: what the computer, or the container around this daemon, still has. */
  readonly availableBytes?: number;
  /** Without a fence: what the voice host itself holds. */
  readonly hostBytes?: number;
}

/** The ferrets and voice count as being AT the soft edge from here on: at the edge itself the kernel already slows every one of them. */
const NEARLY = 0.97;

export const held = (use: GroupUse): number => Math.max(0, use.currentBytes - use.droppableBytes);

/**
 * What voice may still take, and whether it has to end now.
 *
 * With a fence it is the smaller of what is left below voice's own hard edge and below the ferrets' SOFT edge, never the computer's free
 * memory: that belongs to the daemon and to everything else. Without one, voice's own cap is all that holds it, and this computer's free
 * memory where it can be read; nothing here is then kept by the kernel (`hard: false`).
 */
export function voiceRoom(limits: VoiceLimits, reading: RoomReading, fenced: boolean): VoiceRoom {
  const { fleet, voice, availableBytes, hostBytes } = reading;
  const left: number[] = [];
  const own = fenced ? voice && held(voice) : hostBytes;
  let over: VoiceRoom['over'];
  if (fenced) {
    left.push(limits.memoryMaxBytes - (voice === undefined ? 0 : held(voice)));
    if (fleet !== undefined && fleet.softBytes !== null) {
      left.push(fleet.softBytes - held(fleet));
      if (held(fleet) >= fleet.softBytes * NEARLY) over = 'ferrets';
    }
  } else {
    left.push(limits.memoryMaxBytes - (hostBytes ?? 0));
    if (availableBytes !== undefined) left.push(availableBytes);
    if (hostBytes !== undefined && hostBytes > limits.memoryMaxBytes) over = 'voice';
  }
  return {
    bytes: Math.max(0, Math.floor(Math.min(...left))),
    ...(own === undefined ? {} : { held: own }),
    cores: limits.cpus,
    hard: fenced,
    ...(over === undefined ? {} : { over }),
  };
}

/**
 * What the kernel keeps in a group only because nobody needs the room: files read before, and the names of files (`slab_reclaimable`, which git and
 * a search fill). After a day of builds that is most of what a group is charged for: 127 of 161 GB were measured on a busy computer, and counting
 * it as held would refuse voice beside plenty of room. Files that running programs have MAPPED stay counted as held: given back they are read
 * again and again, and a small computer crawls. 0 when it cannot be read.
 */
export function droppable(memoryStat: string | undefined): number {
  const of = (name: string): number => Number(new RegExp(`^${name} (\\d+)$`, 'mu').exec(memoryStat ?? '')?.[1] ?? 0);
  return Math.max(0, of('active_file') + of('inactive_file') - of('file_mapped')) + of('slab_reclaimable');
}

/** `MemAvailable` of `/proc/meminfo` in bytes. */
export function availableMemory(meminfo: string | undefined): number | undefined {
  const found = /^MemAvailable:\s+(\d+)\s+kB$/mu.exec(meminfo ?? '');
  return found === null ? undefined : Number(found[1]) * 1024;
}
