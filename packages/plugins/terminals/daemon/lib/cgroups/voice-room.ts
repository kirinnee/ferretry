import type { VoiceRoom } from '../../../contract/index.ts';
import type { VoiceLimits } from '../protocol/limits.ts';

/** What one group holds: all it is charged for, and of that what only keeps files at hand (the kernel gives it back when asked). */
export interface GroupUse {
  readonly currentBytes: number;
  readonly keptFilesBytes: number;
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

const held = (use: GroupUse): number => Math.max(0, use.currentBytes - use.keptFilesBytes);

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
    cores: limits.cpus,
    hard: fenced,
    ...(over === undefined ? {} : { over }),
  };
}

/** `inactive_file` of a `memory.stat`: files the kernel keeps only because nobody needs the room. 0 when it cannot be read. */
export function keptFiles(memoryStat: string | undefined): number {
  const found = /^inactive_file (\d+)$/mu.exec(memoryStat ?? '');
  return found === null ? 0 : Number(found[1]);
}

/** `MemAvailable` of `/proc/meminfo` in bytes. */
export function availableMemory(meminfo: string | undefined): number | undefined {
  const found = /^MemAvailable:\s+(\d+)\s+kB$/mu.exec(meminfo ?? '');
  return found === null ? undefined : Number(found[1]) * 1024;
}
