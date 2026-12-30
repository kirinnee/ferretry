import type { StatePort } from '@ferretry/kernel/contract';
import {
  type DaemonId,
  DaemonIdSchema,
  DaemonNameSchema,
  DeviceRecordSchema,
  DevicesFile,
  type DevicesFile as DevicesDocument,
  PAIRING_DEVICE_NAME_MAX_LENGTH,
} from '../../lib/wire.ts';
import { DeviceKeySchema } from '../../lib/proof/device-proof.ts';
import type { PairingDeviceRecord, PairingDeviceStore } from '../../lib/pairing/index.ts';
import type { HeldDevices } from './state-held-devices.ts';

export interface PairingState {
  readonly daemonId: DaemonId;
  readonly daemonName: string;
  readonly devices: readonly PairingDeviceRecord[];
}

/** A stored record, checked: the closed record schema, and a key that is an Ed25519 SPKI (today's `DeviceKeySchema`). */
function parseRecord({ heldTo, ...record }: PairingDeviceRecord): PairingDeviceRecord {
  const parsed = DeviceRecordSchema.parse(record);
  DeviceKeySchema.parse(parsed.publicKey);
  return heldTo === undefined ? parsed : { ...parsed, heldTo };
}

/**
 * Device public keys and grants inside Access's state (`devices.json`), bound to ONE daemon identity.
 *
 * The identity itself is the kernel's: this daemon's id and name are handed in, and a document written under another
 * identity (a state home copied between machines, a reset identity) is refused rather than adopted. A document that
 * does not parse is the kernel's damage, and nothing here reads it as "no devices".
 */
export class StatePairingRepository implements PairingDeviceStore {
  private daemonId: DaemonId | undefined;
  private records: readonly PairingDeviceRecord[] | undefined;
  /** The held devices cannot be told: none is known, and their file is never written over. */
  private heldShut = false;
  /** `devices.json` may still hold a copy of a device that is held: that file is written again before anything else. */
  private stale = false;
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly state: StatePort,
    /** Where held devices are kept. Without it this store knows none and takes none. */
    private readonly held: HeldDevices = NO_HELD_DEVICES,
  ) {}

  async open(identity: { readonly daemonId: string; readonly daemonName: string }): Promise<PairingState> {
    const daemonId = DaemonIdSchema.parse(identity.daemonId);
    const name = normalizeDaemonName(identity.daemonName);
    const read = await this.state.read(DevicesFile);
    if (!read.ok) throw new Error(`device grants are damaged: ${read.error.sentence}`);
    let records: readonly PairingDeviceRecord[];
    if (read.value === undefined) {
      records = [];
      await this.state.write(DevicesFile, deviceDocument(daemonId, records));
    } else {
      const document = read.value;
      if (document.daemonId !== daemonId) throw new Error('device grants belong to a different daemon identity');
      if (new Set(document.devices.map(device => device.id)).size !== document.devices.length) {
        throw new Error('device grants contain duplicate identities');
      }
      for (const device of document.devices) DeviceKeySchema.parse(device.publicKey);
      records = document.devices;
    }
    const held = await this.held.read(daemonId);
    this.heldShut = held === undefined;
    // A device in both files is HELD: a move between them ended half way, and the narrower reading is the safe one.
    const heldIds = new Set((held ?? []).map(device => device.id));
    const free = records.filter(device => !heldIds.has(device.id));
    this.stale = free.length !== records.length;
    this.daemonId = daemonId;
    this.records = [...free, ...(held ?? [])];
    // The free copy goes at once, so it is never the only one that can be read; a write that fails is made at the next change.
    if (this.stale) {
      const written = this.state.write(DevicesFile, deviceDocument(daemonId, free));
      await written.then(
        () => {
          this.stale = false;
        },
        () => undefined,
      );
    }
    return { daemonId, daemonName: name, devices: this.records };
  }

  /**
   * The grants this daemon has persisted, in grant order.
   *
   * It reads the CACHE rather than the file, and that is not a shortcut: the cache is what every write
   * keeps in step with the document it just wrote, so re-reading the disk here would let a list
   * disagree with the write that produced it while a queued write is still settling.
   */
  async list(): Promise<readonly PairingDeviceRecord[]> {
    const records = this.records;
    if (records === undefined) throw new Error('pairing state is not open');
    return records;
  }

  async remove(id: string): Promise<boolean> {
    return await this.write(records => {
      const next = records.filter(existing => existing.id !== id);
      return next.length === records.length ? undefined : next;
    });
  }

  async touch(id: string, lastSeenAt: string): Promise<void> {
    await this.write(records =>
      records.some(existing => existing.id === id)
        ? records.map(existing => (existing.id === id ? { ...existing, lastSeenAt } : existing))
        : undefined,
    );
  }

  async rotateKey(id: string, publicKey: string, keyRotatedAt: string): Promise<boolean> {
    return await this.write(records =>
      records.some(existing => existing.id === id)
        ? records.map(existing =>
            existing.id === id ? parseRecord({ ...existing, publicKey, keyRotatedAt }) : existing,
          )
        : undefined,
    );
  }

  /**
   * One device's record, changed INSIDE the write chain: `make` is handed the record as it is in THIS turn (every earlier
   * change has landed) and answers the new record, or `undefined` for "no change, nothing written". What it throws is
   * thrown and nothing is written; the chain goes on. `of` reads ANY device's record as it is in this same turn (who is
   * asking is judged from it too). Answers what the record was and what was written, or `undefined`
   * for a device that is not there (revoked meanwhile: it never comes back).
   */
  async change(
    id: string,
    make: (
      current: PairingDeviceRecord,
      of: (id: string) => PairingDeviceRecord | undefined,
    ) => PairingDeviceRecord | undefined,
  ): Promise<{ readonly before: PairingDeviceRecord; readonly after: PairingDeviceRecord } | undefined> {
    let answer: { readonly before: PairingDeviceRecord; readonly after: PairingDeviceRecord } | undefined;
    await this.write(records => {
      const before = records.find(existing => existing.id === id);
      if (before === undefined) return undefined;
      const made = make(before, other => records.find(existing => existing.id === other));
      if (made === undefined) {
        answer = { before, after: before };
        return undefined;
      }
      const after = parseRecord(made);
      answer = { before, after };
      return records.map(existing => (existing.id === id ? after : existing));
    });
    return answer;
  }

  async add(record: PairingDeviceRecord): Promise<void> {
    await this.write(records => {
      if (record.daemonId !== this.daemonId) throw new Error('a device grant belongs to a different daemon');
      if (records.some(existing => existing.id === record.id)) throw new Error('a device identity already exists');
      return [...records, parseRecord(record)];
    });
  }

  /**
   * Writes what moved, each device to the one file it belongs to. A device that goes from one file to the other is PUT FIRST
   * AND TAKEN AFTER: whatever ends between the two leaves it in both, and there it is held.
   */
  private async writeMoved(
    daemonId: DaemonId,
    before: readonly PairingDeviceRecord[],
    next: readonly PairingDeviceRecord[],
  ): Promise<void> {
    const free = next.filter(record => !isHeld(record));
    const held = next.filter(isHeld);
    const wasFree = before.filter(record => !isHeld(record));
    const writeFree = async (): Promise<void> => {
      await this.state.write(DevicesFile, deviceDocument(daemonId, free));
      this.stale = false;
    };
    const freeMoved = !same(wasFree, free);
    const heldMoved = !same(before.filter(isHeld), held);
    if (heldMoved && this.heldShut)
      throw new Error('the devices held to tags cannot be read now, so nothing was changed');
    if (heldMoved && held.some(record => wasFree.some(each => each.id === record.id))) {
      await this.held.write(daemonId, held);
      // Held from here on, whatever happens to the other file: it is written again at the next change.
      this.stale = true;
      await writeFree().catch(() => undefined);
      return;
    }
    if (freeMoved || this.stale) await writeFree();
    if (!heldMoved) return;
    // A device let go stands in both files now: should the next write be lost it is still held, and its free copy must go again.
    const letGo = free.some(record => !wasFree.some(each => each.id === record.id));
    this.stale = letGo;
    await this.held.write(daemonId, held);
    this.stale = false;
  }

  /**
   * One serialised read-modify-write of the device documents.
   *
   * Every write joins the same `writes` chain for the reason that chain exists: two callers rewriting
   * `devices.json` from two snapshots taken at the same moment would each write a document missing the
   * other's change, and the loser would be silently re-granted access.
   *
   * `change` answers the next list, or `undefined` for "nothing to write" — which is what makes a
   * removal of an id that is already gone report `false` rather than rewriting the file for nothing.
   */
  private async write(
    change: (records: readonly PairingDeviceRecord[]) => readonly PairingDeviceRecord[] | undefined,
  ): Promise<boolean> {
    const operation = this.writes.then(async () => {
      const daemonId = this.daemonId;
      const records = this.records;
      if (daemonId === undefined || records === undefined) throw new Error('pairing state is not open');
      const next = change(records);
      if (next === undefined) return false;
      await this.writeMoved(daemonId, records, next);
      this.records = next;
      return true;
    });
    this.writes = operation.then(
      () => undefined,
      () => undefined,
    );
    return await operation;
  }
}

const NO_HELD_DEVICES: HeldDevices = {
  read: async () => [],
  write: async () => {
    throw new Error('this store keeps no devices held to tags');
  },
};

const isHeld = (record: PairingDeviceRecord): boolean => record.heldTo !== undefined;
/** Whether two lists hold the very same records: a change makes a new record, everything else is handed on as it is. */
const same = (left: readonly PairingDeviceRecord[], right: readonly PairingDeviceRecord[]): boolean =>
  left.length === right.length && left.every((record, index) => record === right[index]);

function deviceDocument(daemonId: DaemonId, devices: readonly PairingDeviceRecord[]): DevicesDocument {
  return { format: 1, daemonId, devices: devices.map(device => DeviceRecordSchema.parse(device)) };
}

/** Hostnames are platform text, not a display-name contract; make them safe and bounded on entry. */
function normalizeDaemonName(value: string): string {
  const cleaned = value.replaceAll(/[\p{Cc}\p{Cf}]/gu, '').trim();
  let bounded = '';
  for (const symbol of cleaned) {
    if (bounded.length + symbol.length > PAIRING_DEVICE_NAME_MAX_LENGTH) break;
    bounded += symbol;
  }
  return DaemonNameSchema.parse(bounded === '' ? 'Ferretry daemon' : bounded);
}
