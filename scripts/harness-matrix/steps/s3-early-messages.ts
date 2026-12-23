/**
 * Step 3 — messages 0, 2, 5 and 8 seconds after a helper starts. A real lead (the program itself, by its own shell tool) starts
 * four helpers with `fy new`; the owner says one more thing to each of them 0, 2, 5 and 8 s after it appears. Every helper must be
 * typed its first task and the message EXACTLY ONCE each, in that order, and answer both.
 * Fault it would have caught: a message to a fresh helper lost ("no live agent to type into").
 */
import {
  type Ctx,
  type Facts,
  type StepDef,
  answered,
  pointerCount,
  send,
  sleep,
  startFerret,
  stateOf,
  waitFor,
} from '../ctx.ts';

const OFFSETS_MS = [0, 2000, 5000, 8000] as const;

interface Listed {
  readonly id: string;
  readonly name: string;
  readonly parent: string;
}

const listFerrets = async (ctx: Ctx): Promise<Listed[]> => {
  const res = await ctx.world.api('GET', '/v1/ferrets');
  const items = Array.isArray(res.json.items)
    ? res.json.items
    : Array.isArray(res.json.ferrets)
      ? res.json.ferrets
      : [];
  return (items as Record<string, unknown>[]).map(f => ({
    id: String(f.id ?? ''),
    name: String(f.name ?? ''),
    parent: String(f.parent ?? f.parentId ?? ''),
  }));
};

export const s3: StepDef = {
  id: '3',
  name: 'Messages 0, 2, 5 and 8 s after the start',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const runs = OFFSETS_MS.map(
      (_, k) => `RUN: fy new --runtime ${ctx.runtime} --name EarlyH${String(k + 1)} "HELPER-TASK-${String(k + 1)}"`,
    ).join('\n');
    const lead = await startFerret(ctx, { name: 'EarlyLead', prompt: `Start four helpers.\n${runs}` });
    const found = new Map<number, { id: string; at: number }>();
    const watch = waitFor(
      'four helpers',
      async () => {
        // the helpers are told apart by their parent; the lead starts them one after the other, and an id begins with its start time
        const known = new Set([...found.values()].map(h => h.id));
        const children = (await listFerrets(ctx))
          .filter(f => f.parent === lead.id && !known.has(f.id))
          .sort((a, b) => a.id.localeCompare(b.id));
        for (const c of children) found.set(found.size + 1, { id: c.id, at: Date.now() });
        return found.size >= OFFSETS_MS.length;
      },
      120_000,
      40,
    );
    // the message goes out OFFSET after the helper was first seen
    const sent = new Map<number, { at: number; code: number; out: string }>();
    const senders: Promise<void>[] = OFFSETS_MS.map(async (offset, i) => {
      const k = i + 1;
      await waitFor('helper seen', () => found.has(k), 120_000, 20);
      const h = found.get(k);
      if (h === undefined) return;
      const wait = h.at + offset - Date.now();
      if (wait > 0) await sleep(wait);
      const at = Date.now();
      const r = send(ctx, h.id, `MSG-EARLY-${String(k)} words`);
      sent.set(k, { at, ...r });
    });
    await Promise.all([watch, ...senders]);
    // all four are given the same total time to answer both (a helper may wait in the machine's start line when it is busy)
    const done = new Map<number, boolean>();
    await Promise.all(
      [...found.entries()].map(async ([k, h]) => {
        done.set(
          k,
          await waitFor(
            'both answered',
            () => answered(ctx, h.id, 1) && answered(ctx, h.id, 2),
            Number(process.env.HM_S3_WAIT_MS ?? 240_000),
            300,
          ),
        );
      }),
    );
    const helpers: Record<string, unknown>[] = [];
    for (let i = 0; i < OFFSETS_MS.length; i++) {
      const k = i + 1;
      const h = found.get(k);
      const s = sent.get(k);
      if (h === undefined) {
        helpers.push({ k, offsetMs: OFFSETS_MS[i], seen: false });
        continue;
      }
      const both = done.get(k) === true;
      const state = await stateOf(ctx, h.id);
      helpers.push({
        k,
        offsetMs: OFFSETS_MS[i],
        seen: true,
        sendCode: s?.code ?? -1,
        sendSaid: s?.out ?? '',
        firstTyped: pointerCount(ctx, h.id, 1),
        messageTyped: pointerCount(ctx, h.id, 2),
        firstAnswered: answered(ctx, h.id, 1),
        messageAnswered: answered(ctx, h.id, 2),
        bothAnswered: both,
        stateAtEnd: state,
        modelRequests: ctx.model.of(h.id).length,
        sentToAnsweredMs: both
          ? (ctx.model.of(h.id).findLast(x => x.turn === 2 && x.answered === 'text')?.at ?? 0) - (s?.at ?? 0)
          : -1,
      });
      ctx.log(`helper ${String(k)} (+${String(OFFSETS_MS[i])} ms): ${both ? 'both answered' : 'NOT both answered'}`);
    }
    return { leadStarted: lead.status < 300, helpers };
  },
};
