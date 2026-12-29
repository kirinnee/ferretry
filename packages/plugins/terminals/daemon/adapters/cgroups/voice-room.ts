import { join } from 'node:path';
import type { VoiceRoom } from '../../../contract/index.ts';
import {
  availableMemory,
  type CgroupHostFacts,
  type EnforcementState,
  type GroupUse,
  keptFiles,
  parseCapFile,
  type RoomReading,
  sliceCgroupPath,
  userManagerPath,
  VOICE_SLICE,
  FLEET_SLICE,
  voiceRoom,
} from '../../lib/cgroups/index.ts';
import type { ProcessTreePort } from '../../lib/session/processes/ports.ts';
import { voiceLimits } from '../../lib/protocol/limits.ts';
import { readFile } from '../host/fs.ts';

export interface VoiceRoomParts {
  readonly host: CgroupHostFacts;
  readonly enforcement: { current(): Promise<EnforcementState> };
  /** Whether limits are switched on (they are unless the owner switched them off). */
  readonly limited: () => Promise<boolean>;
  readonly tree: Pick<ProcessTreePort, 'tree'>;
  readonly daemonPid: number;
  /** Reads one file; `undefined` when it cannot be read. */
  readonly text?: (path: string) => Promise<string | undefined>;
  readonly cgroupRoot?: string;
  readonly meminfo?: string;
}

const hostText = async (path: string): Promise<string | undefined> =>
  await readFile(path, 'utf8').catch(() => undefined);

/**
 * Reads the room voice has: a handful of small files with a fence, the process list without one. Asked before a model is loaded and once a
 * second while one is, only by the voice plugin (`PlacementApi.voiceRoom`).
 */
export class VoiceRoomReader {
  private readonly text: (path: string) => Promise<string | undefined>;
  private readonly root: string;

  constructor(private readonly parts: VoiceRoomParts) {
    this.text = parts.text ?? hostText;
    this.root = parts.cgroupRoot ?? '/sys/fs/cgroup';
  }

  /** `hostPid`: the running voice host, for the reading without a fence. */
  async read(hostPid?: number): Promise<VoiceRoom> {
    const { host } = this.parts;
    const manager = host.ownCgroup === undefined ? undefined : userManagerPath(host.ownCgroup);
    const fenced =
      manager !== undefined &&
      (await this.parts.limited()) &&
      (await this.parts.enforcement.current()).kind === 'cgroups';
    return voiceRoom(voiceLimits(host), fenced ? await this.fenced(manager) : await this.open(hostPid), fenced);
  }

  private async fenced(manager: string): Promise<RoomReading> {
    const folder = (slice: string): string => join(this.root, manager, ...sliceCgroupPath(slice));
    const [fleet, soft, voice] = await Promise.all([
      this.use(folder(FLEET_SLICE)),
      this.text(join(folder(FLEET_SLICE), 'memory.high')),
      this.use(folder(VOICE_SLICE)),
    ]);
    const softBytes = soft === undefined ? undefined : parseCapFile(soft);
    return {
      ...(fleet === undefined || softBytes === undefined ? {} : { fleet: { ...fleet, softBytes } }),
      ...(voice === undefined ? {} : { voice }),
    };
  }

  private async open(hostPid: number | undefined): Promise<RoomReading> {
    const [hostBytes, availableBytes] = await Promise.all([this.held(hostPid), this.available()]);
    return {
      ...(hostBytes === undefined ? {} : { hostBytes }),
      ...(availableBytes === undefined ? {} : { availableBytes }),
    };
  }

  /** What one group is charged for; `undefined` for a group that is not there. */
  private async use(folder: string): Promise<GroupUse | undefined> {
    const [current, stat] = await Promise.all([
      this.text(join(folder, 'memory.current')),
      this.text(join(folder, 'memory.stat')),
    ]);
    const currentBytes = current === undefined ? undefined : parseCapFile(current);
    if (currentBytes === undefined || currentBytes === null) return undefined;
    return { currentBytes, keptFilesBytes: keptFiles(stat) };
  }

  /** The computer's free memory, or what is left in the group around this daemon that sets the budget, when that is less. Linux only. */
  private async available(): Promise<number | undefined> {
    const { host } = this.parts;
    if (host.platform !== 'linux') return undefined;
    const free = availableMemory(await this.text(this.parts.meminfo ?? '/proc/meminfo'));
    if (host.memoryCeilingBytes >= host.physicalBytes) return free;
    const around = await this.use(this.budgetGroup());
    if (around === undefined) return free;
    const left = Math.max(0, host.memoryCeilingBytes - (around.currentBytes - around.keptFilesBytes));
    return free === undefined ? left : Math.min(free, left);
  }

  /** The folder of the group whose cap is the budget: a container's own (the root), or the user's slice. */
  private budgetGroup(): string {
    const { ownCgroup, ceilingCap } = this.parts.host;
    const steps = (ownCgroup ?? '').split('/').filter(step => step.length > 0);
    return join(this.root, ...steps.slice(0, steps.indexOf(ceilingCap?.unit ?? '') + 1));
  }

  /** What the voice host holds, from the daemon's own children: the one list every platform here can read. */
  private async held(hostPid: number | undefined): Promise<number | undefined> {
    if (hostPid === undefined) return undefined;
    const read = await this.parts.tree.tree(this.parts.daemonPid);
    return read.kind === 'read' ? read.rows.find(row => row.pid === hostPid)?.rssBytes : undefined;
  }
}
