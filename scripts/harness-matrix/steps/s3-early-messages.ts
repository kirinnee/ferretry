/**
 * Step 3 — messages 0, 2, 5 and 8 seconds after a helper starts. A real lead (the program itself, by its own shell tool) starts
 * four helpers with `fy new`; the owner says one more thing to each of them 0, 2, 5 and 8 s after it appears. Every helper must be
 * typed its first task and the message EXACTLY ONCE each, in that order, and answer both (each with its own nonce, and each answer
 * must stand in the program's own transcript). All four helpers must exist, be sent to, and be answered, or the step is not green.
 * Fault it would have caught: a message to a fresh helper lost ("no live agent to type into").
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Ctx,
  type Facts,
  type StepDef,
  answeredAt,
  answeredNonce,
  knownStateOf,
  listFerrets,
  newNonce,
  send,
  sleep,
  startFerret,
  typedNonce,
  waitFor,
  waitSaid,
} from '../ctx.ts';

const OFFSETS_MS = [0, 2000, 5000, 8000] as const;

/** What the daemon's start line says a ferret waits for ("load" = the machine's own pressure rule holds it), or '' when it says nothing. */
const waitingFor = (ctx: Ctx, id: string): string => {
  try {
    const raw = JSON.parse(
      readFileSync(join(ctx.world.fyHome, 'state', 'ferrets', id, 'start-queue.json'), 'utf8'),
    ) as { waitingFor?: unknown };
    return typeof raw.waitingFor === 'string' ? raw.waitingFor : '';
  } catch {
    return '';
  }
};

export const s3: StepDef = {
  id: '3',
  name: 'Messages 0, 2, 5 and 8 s after the start',
  startsOn: 'build',
  async run(ctx: Ctx): Promise<Facts> {
    const firstNonces = OFFSETS_MS.map(() => newNonce());
    const messageNonces = OFFSETS_MS.map(() => newNonce());
    const runs = OFFSETS_MS.map(
      (_, k) =>
        `RUN: fy new --runtime ${ctx.runtime} --name EarlyH${String(k + 1)} "${firstNonces[k] ?? ''} HELPER-TASK-${String(k + 1)}"`,
    ).join('\n');
    const leadNonce = newNonce();
    const lead = await startFerret(ctx, { name: 'EarlyLead', prompt: `${leadNonce} Start four helpers.\n${runs}` });
    // the world holds the lead and its four helpers only; the lead starts them one after the other, so the k-th ferret to appear is helper k
    // (the daemon names a ferret itself, whatever --name says). That its first task is really its own is checked by the nonce count below.
    const found = new Map<number, { id: string; at: number }>();
    const watch = waitFor(
      'four helpers',
      async () => {
        const known = new Set([...found.values()].map(h => h.id));
        for (const f of (await listFerrets(ctx)).filter(x => !known.has(x.id) && x.id !== lead.id)) {
          const k = found.size + 1;
          if (k <= OFFSETS_MS.length) found.set(k, { id: f.id, at: Date.now() });
        }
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
      const r = send(ctx, h.id, `${messageNonces[i] ?? ''} words`);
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
            () =>
              answeredNonce(ctx, h.id, firstNonces[k - 1] ?? '') &&
              answeredNonce(ctx, h.id, messageNonces[k - 1] ?? ''),
            Number(process.env.HM_S3_WAIT_MS ?? 240_000),
            300,
          ),
        );
      }),
    );
    const said = await waitSaid(ctx, [...firstNonces, ...messageNonces]);
    const helpers: Record<string, unknown>[] = [];
    for (let i = 0; i < OFFSETS_MS.length; i++) {
      const k = i + 1;
      const h = found.get(k);
      const s = sent.get(k);
      const first = firstNonces[i] ?? '';
      const msg = messageNonces[i] ?? '';
      if (h === undefined) {
        helpers.push({ k, offsetMs: OFFSETS_MS[i], seen: false });
        continue;
      }
      const both = done.get(k) === true;
      helpers.push({
        k,
        offsetMs: OFFSETS_MS[i],
        seen: true,
        sendCode: s?.code ?? -1,
        sendSaid: s?.out ?? '',
        firstTyped: typedNonce(ctx, h.id, first),
        messageTyped: typedNonce(ctx, h.id, msg),
        firstAnswered: answeredNonce(ctx, h.id, first),
        messageAnswered: answeredNonce(ctx, h.id, msg),
        firstSaid: said.has(first),
        messageSaid: said.has(msg),
        bothAnswered: both,
        // the message was answered after it was sent, and after the first task was answered
        orderedRight:
          both &&
          answeredAt(ctx, h.id, msg) >= answeredAt(ctx, h.id, first) &&
          answeredAt(ctx, h.id, msg) > (s?.at ?? 0),
        stateAtEnd: await knownStateOf(ctx, h.id),
        waitingFor: waitingFor(ctx, h.id),
        modelRequests: ctx.model.of(h.id).length,
        sentToAnsweredMs: both ? answeredAt(ctx, h.id, msg) - (s?.at ?? 0) : -1,
      });
      ctx.log(`helper ${String(k)} (+${String(OFFSETS_MS[i])} ms): ${both ? 'both answered' : 'NOT both answered'}`);
    }
    return {
      leadStarted: lead.status < 300 && lead.id !== '',
      leadAnswered: answeredNonce(ctx, lead.id, leadNonce),
      helperCount: found.size,
      helpers,
    };
  },
};
