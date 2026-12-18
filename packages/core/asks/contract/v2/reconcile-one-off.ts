import type { AsksApiV2 } from './api.ts';
import type { AskId } from './ids.ts';
import type { RaiseInput } from './input.ts';
import { oneOffHash, oneOffKey, oneOffTopicKey } from './topics.ts';

export type ReconcileAsks = Pick<AsksApiV2, 'find' | 'show' | 'raise' | 'close' | 'oneOff'>;

/** The producer's desired generation and wording. Asks rows never decide which generation is current. */
export interface DesiredOneOff {
  readonly key: string;
  readonly input: RaiseInput;
  readonly after: string;
}

export interface OneOffRow {
  readonly id: AskId;
  readonly key: string;
  readonly topic: boolean;
  readonly version: number;
}

/** A walk reads at most this many pages of one key prefix (each at most 200): a producer holds far fewer, and a runaway listing ends. */
const MAX_PAGES = 25;

/** All open pieces, including topics with no agenda and agendas with no card, across every generation. */
export async function oneOffRows(asks: Pick<ReconcileAsks, 'find' | 'show'>, prefix: string): Promise<OneOffRow[]> {
  const rows: OneOffRow[] = [];
  for (const keyPrefix of [prefix, oneOffKey(prefix), oneOffTopicKey(prefix)]) {
    let cursor: string | undefined;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const page = await asks.find({
        keyPrefix,
        state: ['open'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const full = await asks.show(row.id);
        if (full?.raiseKey !== undefined) {
          const key = full.raiseKey;
          rows.push({
            id: row.id,
            topic: full.type === 'topic',
            version: full.version,
            key: key.startsWith(oneOffKey(prefix))
              ? key.slice(7)
              : key.startsWith(oneOffTopicKey(prefix))
                ? key.slice(7)
                : key,
          });
        }
      }
      if (page.next === null) break;
      cursor = page.next;
    }
  }
  return rows;
}

/**
 * Run ONLY under the producer's request queue (raise, close and startup share it). Make actual = desired:
 * close old cards/agendas, then fill missing current pieces by generation keys. Topics follow the normal seven-day prune.
 * Repeating a pass changes nothing.
 */
export async function reconcileOneOff(
  asks: ReconcileAsks,
  key: string,
  familyOf: (generationKey: string) => string | undefined,
  desired: DesiredOneOff | undefined,
  cancelled: () => boolean = () => false,
): Promise<AskId | undefined> {
  for (const row of await oneOffRows(asks, key)) {
    if (cancelled()) return undefined;
    if (!row.topic && familyOf(row.key) === key && row.key !== desired?.key)
      await asks.close(row.id, { reason: 'withdrawn' }, { requestId: `oneoff-end:${row.id}:v${row.version}` });
  }
  if (desired === undefined) return undefined;
  const known = await asks.find({ key: desired.key, limit: 1 });
  if (cancelled()) return undefined;
  const id =
    known.rows[0]?.id ??
    (await asks.raise(desired.input, {
      requestId: `oneoff-card:${oneOffHash(desired.key)}`,
      raiseKey: desired.key,
    }));
  // A failed topic/agenda write does not take away the input form. The next pass retries the SAME keys.
  await asks
    .oneOff?.({
      key: desired.key,
      title: desired.input.title,
      premise: desired.input.why,
      context: desired.input.context,
      after: desired.after,
      urgency: desired.input.urgency,
    })
    .catch(() => undefined);
  return id;
}
