import { describe, expect, test } from 'bun:test';
import { access, readFile } from 'node:fs/promises';
import type { MachineHold } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import {
  AGENT_ORIGIN,
  type FerretId,
  type OpeningAttachmentsSource,
  PERSON_ORIGIN,
  type StartRequest,
} from '../../../../contract/index.ts';
import type { QueuedStart } from '../../../../contract/state/start-queue.state.ts';
import { FILES_NOT_KEPT } from '../../../../daemon/lib/ferrets/start-explanation.ts';
import { StartLine } from '../../../../daemon/lib/ferrets/start-line.ts';
import type { FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { turnFileInstruction } from '../../../../daemon/lib/protocol/turn-handoff.ts';
import { IDS, started, turnFile, world, type World } from '../../../support/daemon/deliver-turns-world.ts';

/**
 * A start that WAITED in line and is refused when its turn comes: its words stood only in the waiting request, which goes with the refusal.
 * They are kept where every start keeps them, so a Resume sends them, once. Fixture values only.
 */
const KID = IDS[1] as FerretId;
const LEAD = IDS[0] as FerretId;
const ASK: StartRequest = { folder: '/work', by: 'ferret', prompt: 'water the shed', parent: LEAD };
const HELD: MachineHold = { reason: 'memory', holdStarts: true, shedOptional: true };
const OPEN: MachineHold = { reason: 'healthy', holdStarts: false, shedOptional: false };

async function waiting(options: { readonly source?: OpeningAttachmentsSource; readonly save?: () => void } = {}) {
  const w = await world([], undefined, true, options.source);
  await started(w, 'lead it');
  const machine = { now: HELD };
  const ports = w.ports as { -readonly [Key in keyof FerretsPorts]: FerretsPorts[Key] };
  ports.stateHomeHolding = async () => undefined;
  ports.machineHold = () => machine.now;
  const files = new Map<string, QueuedStart>();
  w.service.bindStartLine(
    new StartLine({
      save: async (ferret, queued) => {
        options.save?.();
        files.set(ferret, queued);
      },
      read: async ferret => files.get(ferret),
      remove: async ferret => void files.delete(ferret),
      show: (ferret, wait) => w.registry.putQueued(ferret, wait),
      now: () => '2026-11-08T10:00:00.000Z' as never,
    }),
  );
  const before = w.runner.deliveries.length;
  return { w, ports, machine, files, typed: () => w.runner.deliveries.slice(before).map(each => each.delivery.text) };
}

const released = async (each: Awaited<ReturnType<typeof waiting>>) => {
  each.machine.now = OPEN;
  return (await each.w.service.releaseQueued(KID))?.result;
};
const task = async (w: World) => await readFile(turnFile(w, KID, 1), 'utf8');
const resume = async (w: World) => await w.service.resume(KID, undefined, { origin: PERSON_ORIGIN });

describe('the words of a start that waited in line', () => {
  test('are kept when its turn comes and it is refused, and a Resume sends them once', async () => {
    const each = await waiting();
    const { w, ports, files } = each;
    expect(await w.service.start(ASK, AGENT_ORIGIN)).toEqual(ok(KID));
    const folder = ports.folder;
    ports.folder = () => ({ ok: false, error: 'the folder of this start is gone' }) as never;

    expect(await released(each)).toMatchObject({ ok: false, error: { reason: 'the folder of this start is gone' } });

    expect(w.registry.get(KID)).toMatchObject({
      state: 'stopped',
      cause: { kind: 'start_failed', explained: 'the folder of this start is gone' },
    });
    expect(files.size).toBe(0);
    expect(await task(w)).toContain('water the shed');
    expect(await task(w)).not.toContain(FILES_NOT_KEPT);
    expect(await w.service.firstMessageKept(KID)).toEqual({ messageNotSent: true });
    expect(each.typed()).toEqual([]);

    ports.folder = folder;
    expect((await resume(w)).ok).toBe(true);
    expect(each.typed()).toEqual([turnFileInstruction(turnFile(w, KID, 1))]);
    expect(await w.service.firstMessageKept(KID)).toEqual({});
  });

  test('are kept when it could not even be put in line', async () => {
    const each = await waiting({
      save: () => {
        throw new Error('disk full');
      },
    });
    expect((await each.w.service.start(ASK, AGENT_ORIGIN)).ok).toBe(false);
    expect(await task(each.w)).toContain('water the shed');
    expect(await each.w.service.firstMessageKept(KID)).toEqual({ messageNotSent: true });
  });

  test('a start that could not be put in line is refused with its reason, also when its end cannot be written', async () => {
    const full = (): never => {
      throw new Error('disk full');
    };
    const each = await waiting({ save: full });
    const { save } = each.ports;
    each.ports.save = async record => (record.state === 'stopped' ? full() : await save(record));
    expect(await each.w.service.start(ASK, AGENT_ORIGIN)).toMatchObject({
      ok: false,
      error: { reason: 'the machine is full and this start could not be put in line, so it did not start' },
    });
    expect(each.w.registry.get(KID)?.state).toBe('starting');
  });

  test('take their files along, and stay without them, saying so, when those cannot be taken any more', async () => {
    let takes: 'yes' | 'refused' | 'broken' = 'yes';
    const source: OpeningAttachmentsSource = {
      plan: ({ directory }) => {
        if (takes === 'broken') throw new Error('made up');
        if (takes === 'refused') return { ok: false, error: 'no files today' } as never;
        const files = [{ file: `${directory}/a.txt`, contents: new Uint8Array([1]) }];
        return ok({ section: 'One file came along.', files });
      },
    } as OpeningAttachmentsSource;
    for (const then of ['yes', 'refused', 'broken'] as const) {
      takes = 'yes';
      const each = await waiting({ source });
      const initialAttachments = [{ filename: 'a.txt', base64: 'AQ==' }];
      expect(await each.w.service.start({ ...ASK, options: { initialAttachments } }, AGENT_ORIGIN)).toEqual(ok(KID));
      each.ports.folder = () => ({ ok: false, error: 'gone' }) as never;
      takes = then;
      const still = then === 'yes';
      expect((await released(each))?.ok).toBe(false);
      const words = await task(each.w);
      expect(words).toContain('water the shed');
      expect(words.includes('One file came along.')).toBe(still);
      expect(words.includes(FILES_NOT_KEPT)).toBe(!still);
      expect(await each.w.service.firstMessageKept(KID)).toEqual(
        still ? { messageNotSent: true } : { messageNotSent: true, filesLost: true },
      );
      expect(
        await access(`${each.w.folderOf(KID)}/attachments/a.txt`).then(
          () => true,
          () => false,
        ),
      ).toBe(still);
    }
  });

  test('of one somebody stopped meanwhile are not written, and a write that breaks never changes how the start ends', async () => {
    const stopped = await waiting();
    await stopped.w.service.start(ASK, AGENT_ORIGIN);
    stopped.ports.folder = () => {
      const record = stopped.w.registry.get(KID)!;
      stopped.w.registry.put({ ...record, state: 'stopped', cause: { kind: 'stopped' } });
      return { ok: false, error: 'gone' } as never;
    };
    expect((await released(stopped))?.ok).toBe(false);
    expect(stopped.w.registry.get(KID)?.cause).toEqual({ kind: 'stopped' });
    expect(
      await task(stopped.w).then(
        () => true,
        () => false,
      ),
    ).toBe(false);

    const broken = await waiting();
    await broken.w.service.start(ASK, AGENT_ORIGIN);
    broken.ports.folder = () => ({ ok: false, error: 'gone' }) as never;
    const session = broken.ports.session!;
    broken.ports.session = {
      ...session,
      prepare: async () => {
        throw new Error('disk full');
      },
    };
    expect((await released(broken))?.ok).toBe(false);
    expect(broken.w.registry.get(KID)?.cause).toEqual({ kind: 'start_failed', explained: 'gone' });
    expect(await broken.w.service.firstMessageKept(KID)).toEqual({});
  });
});
