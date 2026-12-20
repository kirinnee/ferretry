import { describe, expect, test } from 'bun:test';
import type { BusPeer, StreamEvent, StreamFrom } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import type { FerretId } from '../../../contract/index.ts';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { parseSavedRegisters } from '../../../daemon/lib/tail/registers.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { nextId, settle } from './support.ts';

/** A small seeded generator: the same seed is the same run, so a failure is a seed to replay. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ['oak', 'elm', 'ash', 'fir'];
const turns = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i += 1) await settle();
};

/** A pretend Tail host: logs, tails, registers and a link that can be cut; answers come late, wrong or not at all while `chaos` is on. */
function pretendHost(random: () => number) {
  const rows = new Map<string, number>();
  const checkpointed = new Set<string>();
  const tails = new Set<string>();
  const version = new Map<string, number>();
  /** A half-written message per ferret: its text, or `null` once it was finished. It never carries over a restart. */
  const partials = new Map<string, string | null>();
  let restarts = 0;
  /** `gens`: how many times the run attached or detached each ferret so far (a ferret attached again is a new entry). */
  const world = { chaos: true, boot: 'b', gens: {} as Record<string, number> };
  const peers: PretendPeer[] = [];
  interface PretendPeer {
    readonly peer: BusPeer<TailsApi>;
    closed: boolean;
    listener?: (event: StreamEvent<never, never>) => void;
    onRegisters?: (body: unknown) => void;
    /** What this peer's newest resume said: the heads a `true` link must have reached. */
    /** The heads each resume this peer answered named, oldest first, with how often each ferret had been (de)attached. */
    resumes: { heads: Map<string, number>; gens: Record<string, number> }[];
  }
  const headOf = (ferret: string): { epoch: number; seq: number } | null => {
    const count = rows.get(ferret) ?? 0;
    return count > 0 || checkpointed.has(ferret) ? { epoch: 1, seq: count } : null;
  };
  const registersOf = (ferret: string): string => {
    const n = version.get(ferret) ?? 0;
    return n === 0
      ? '{}'
      : JSON.stringify({
          ...(partials.has(ferret)
            ? {
                partial: {
                  version: { boot: world.boot, n },
                  value: partials.get(ferret) === null ? null : { recordId: 'r1', text: 'half' },
                },
              }
            : {}),
          turn: {
            version: { boot: world.boot, n },
            value: { state: n % 2 === 0 ? 'idle' : 'working', since: '2026-12-19T00:00:00.000Z' },
          },
        });
  };
  const fail = (code: string) => ({ ok: false, error: { code, sentence: 'The host did not answer this.' } });
  const wrong = (): string | undefined =>
    world.chaos && random() < 0.2 ? ['busy', 'closed', 'refused'][Math.floor(random() * 3)] : undefined;

  const answer = (peer: PretendPeer, method: string, body: unknown): unknown => {
    const asked = body as { ferretId: string; after: number };
    const failure = wrong();
    if (failure !== undefined) {
      // Sometimes the host DID the work and only the answer was lost.
      if (method === 'tails.attach' && failure === 'closed' && random() < 0.5) tails.add(asked.ferretId);
      return fail(failure);
    }
    switch (method) {
      case 'tails.resume': {
        const ferrets = [];
        const unreadable: string[] = [];
        const heads = new Map<string, number>();
        peer.resumes.push({ heads, gens: { ...world.gens } });
        for (const ferret of tails) {
          const head = headOf(ferret);
          if (world.chaos && random() < 0.1) unreadable.push(ferret);
          else if (head !== null) {
            ferrets.push({ ferretId: ferret, ...head, registers: registersOf(ferret) });
            heads.set(ferret, head.seq);
          }
        }
        return { ok: true, value: { boot: world.boot, ferrets, unreadable } };
      }
      case 'tails.attach':
        tails.add(asked.ferretId);
        return { ok: true, value: headOf(asked.ferretId) };
      case 'tails.detach':
        tails.delete(asked.ferretId);
        return { ok: true, value: { head: headOf(asked.ferretId) } };
      default: {
        const top = rows.get(asked.ferretId) ?? 0;
        const page = world.chaos && random() < 0.05 ? 0 : 1 + Math.floor(random() * 6);
        const count = Math.max(0, Math.min(page, top - asked.after));
        const records = Array.from({ length: count }, (_, i) => ({
          recordId: `r${asked.after + 1 + i}`,
          epoch: 1,
          seq: asked.after + 1 + i,
          kind: 'assistant-text',
          text: `t${asked.after + 1 + i}`,
        }));
        return { ok: true, value: { records, gapBefore: false } };
      }
    }
  };

  const make = (): PretendPeer => {
    const state: PretendPeer = { closed: false, resumes: [], peer: undefined as never };
    const peer = {
      call: async (_id: unknown, method: string, body: unknown) => {
        for (let i = Math.floor(random() * 4); i > 0; i -= 1) await Promise.resolve();
        return answer(state, method, body);
      },
      cancel: () => undefined,
      onEvent: (_topic: string, listener: (body: unknown) => void) => {
        state.onRegisters = listener;
        return () => {
          state.onRegisters = undefined;
        };
      },
      open: (_topic: string, _from: StreamFrom, listener: (event: StreamEvent<never, never>) => void) => {
        state.listener = listener;
        return () => {
          state.listener = undefined;
        };
      },
    } as unknown as BusPeer<TailsApi>;
    (state as { peer: BusPeer<TailsApi> }).peer = peer;
    peers.push(state);
    return state;
  };
  const newest = (): PretendPeer | undefined => peers.at(-1);
  const item = (body: unknown) => ({ kind: 'item', version: { epoch: 1, seq: 1 }, body }) as never;

  return {
    world,
    rows,
    tails,
    make,
    newest,
    append: (ferret: string): void => {
      const seq = (rows.get(ferret) ?? 0) + 1;
      rows.set(ferret, seq);
      if (!tails.has(ferret)) return;
      newest()?.listener?.(
        item({
          ferretId: ferret,
          record: { recordId: `r${seq}`, epoch: 1, seq, kind: 'assistant-text', text: `t${seq}` },
        }),
      );
    },
    checkpoint: (ferret: string): void => void checkpointed.add(ferret),
    lost: (): void => newest()?.listener?.(item({ lost: true })),
    registersOf,
    /** The host process restarts: another boot, its tails gone, registers restored (count 1) without the half-written text. */
    restart: (): void => {
      restarts += 1;
      world.boot = `b${restarts}`;
      tails.clear();
      partials.clear();
      for (const [ferret, n] of version) if (n > 0) version.set(ferret, 1);
    },
    /** Changes a ferret's registers; `true` when the host told the link about it. */
    bump: (ferret: string): boolean => {
      version.set(ferret, (version.get(ferret) ?? 0) + 1);
      // A partial appears on some changes only: after a restart a snapshot has none until the host writes one again.
      const roll = random();
      if (roll < 0.25) partials.set(ferret, 'half');
      else if (roll < 0.5 && partials.has(ferret)) partials.set(ferret, null);
      const told = tails.has(ferret) ? newest()?.onRegisters : undefined;
      told?.({ ferretId: ferret, registers: registersOf(ferret) });
      return told !== undefined;
    },
  };
}

const heldBy = async (mirror: ReturnType<typeof createTailMirror>, ferret: string): Promise<string[] | 'none'> => {
  const heard: string[] = [];
  const controller = new AbortController();
  const run = (async () => {
    try {
      for await (const event of mirror.feed.subscribe(
        ferret as FerretId,
        { epoch: 1, seq: 0 },
        { signal: controller.signal },
      ))
        if (event.type === 'record') heard.push(event.record.recordId);
    } catch {
      heard.push('none');
    }
  })();
  await turns(2);
  controller.abort();
  await run;
  return heard[0] === 'none' ? 'none' : heard;
};

describe('the tail mirror under every interleaving (seeded)', () => {
  for (let seed = 1; seed <= 200; seed += 1)
    test(`seed ${seed}: drops, resumes, detaches, attaches, failed reads and live rows end with every window equal to its log`, async () => {
      const random = seeded(seed * 7919);
      const host = pretendHost(random);
      const time = fixedClock();
      const versions = new Map<string, { boot: string; n: number }>();
      const regressions: string[] = [];
      const mirror = createTailMirror({
        newId: nextId,
        clock: time,
        onRegisters: (ferret, snapshot) => {
          const seen = snapshot.turn?.version;
          const before = versions.get(ferret);
          if (seen !== undefined && before?.boot === seen.boot && seen.n < before.n)
            regressions.push(`${ferret}: ${before.n} -> ${seen.n}`);
          if (seen !== undefined) versions.set(ferret, seen);
        },
      });
      const wanted = new Set<string>();
      const pending: Promise<unknown>[] = [];
      /** Links that said `true`, with the heads the host named at that moment: checked before the next thing the run does. */
      const wholes: { heads: Map<string, number>; gens: Record<string, number> }[][] = [];
      const verify = async (): Promise<void> => {
        for (const answers of wholes.splice(0)) {
          const failures: string[][] = [];
          for (const { heads, gens } of answers) {
            const missing: string[] = [];
            for (const [ferret, seq] of heads) {
              // A ferret attached or detached again since the host answered is another entry: not this link's to have caught up.
              if ((host.world.gens[ferret] ?? 0) !== (gens[ferret] ?? 0)) continue;
              const held = await heldBy(mirror, ferret);
              if (held !== 'none' && held.length < seq) missing.push(`${ferret}: ${held.length} of ${seq}`);
            }
            failures.push(missing);
          }
          // The link's answer is that of its last resume, or of the one before when another was asked in the same breath.
          expect(failures.some(missing => missing.length === 0) ? [] : failures).toEqual([]);
        }
      };
      const relink = (): void => {
        mirror.unlink();
        const mine = host.make();
        const linking = mirror.link(mine.peer);
        pending.push(linking);
        // `true` means every ferret the host named is held up to the head it named (more may have been written since).
        void linking.then(whole => void (whole && wholes.push(mine.resumes.slice(-2))));
      };
      relink();
      for (let step = 0; step < 90; step += 1) {
        const ferret = NAMES[Math.floor(random() * NAMES.length)] as string;
        await verify();
        const pick = random();
        if (pick < 0.3) host.append(ferret);
        else if (pick < 0.4) {
          wanted.add(ferret);
          host.world.gens[ferret] = (host.world.gens[ferret] ?? 0) + 1;
          pending.push(mirror.attach(ferret, 'h', `/${ferret}`));
        } else if (pick < 0.5) {
          wanted.delete(ferret);
          host.world.gens[ferret] = (host.world.gens[ferret] ?? 0) + 1;
          pending.push(mirror.detach(ferret));
        } else if (pick < 0.58) relink();
        else if (pick < 0.62) mirror.unlink();
        else if (pick < 0.68) host.lost();
        else if (pick < 0.74) {
          // The host sends its WHOLE saved snapshot: whatever the mirror holds of this ferret is that snapshot the moment it is heard.
          const told = host.bump(ferret);
          const held = mirror.registers(ferret);
          if (told && mirror.linked() && held !== undefined)
            expect(held).toEqual(parseSavedRegisters(host.registersOf(ferret)));
        } else if (pick < 0.76) host.checkpoint(ferret);
        else if (pick < 0.79) {
          host.restart();
          relink();
        } else {
          await time.advance(Math.floor(random() * 3_000));
          await turns(Math.floor(random() * 4));
        }
      }
      // The host answers properly from here, and the link is made once more as a restarted daemon would.
      host.world.chaos = false;
      relink();
      for (let i = 0; i < 90; i += 1) {
        await time.advance(5_000);
        await turns(3);
      }
      await Promise.all(pending);
      await verify();

      expect(regressions).toEqual([]);
      expect([...host.tails].sort()).toEqual([...wanted].sort());
      for (const ferret of NAMES) {
        const held = await heldBy(mirror, ferret);
        if (!wanted.has(ferret)) {
          expect(held).toBe('none');
          expect(mirror.registers(ferret)).toBeUndefined();
        } else {
          expect(held).toEqual(Array.from({ length: host.rows.get(ferret) ?? 0 }, (_, i) => `r${i + 1}`));
          // What the host named in the final resume is what the mirror holds, with nothing left of an earlier start.
          if (host.newest()?.resumes.at(-1)?.heads.has(ferret))
            expect(mirror.registers(ferret)).toEqual(parseSavedRegisters(host.registersOf(ferret)));
        }
      }
    });
});
