/** Helpers for the Find reader's tests: a reader over a real `asks.sqlite`, a fake vault, and direct writes that move the change log as a real write does. */
import { SELF_CALLER, requestDigest, type Statement } from '@ferretry/kernel/worker-db';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import type { AskState, RaiseInput } from '../../../contract/v2/index.ts';
import { FindReader } from '../../../daemon/find/index.ts';
import type { AsksRig } from './asks-db-rig.ts';

export const SECRET = 'sk-live-0123456789abcdef';

/** A vault that knows `secrets`: its scope replaces each with a marker. Only `text` is ever called by the reader. */
const fakeRedaction = (secrets: readonly string[] = [SECRET]): Pick<Redaction, 'read'> => ({
  read: async fn =>
    await fn({
      text: (s: string) => secrets.reduce((text, secret) => text.split(secret).join('[masked]'), s),
    } as RedactionScope),
});

export const readerOf = (
  rig: AsksRig,
  redaction: Pick<Redaction, 'read'> = fakeRedaction(),
  options: { readonly pageBytes?: number } = {},
): FindReader =>
  new FindReader({ store: rig.store(), clock: { now: () => '2030-01-01T00:00:00.000Z' }, redaction, ...options });

let counter = 0;
export const ask = (n: number, extra: Partial<RaiseInput> = {}): RaiseInput => ({
  kind: 'yesno',
  title: `Ask ${n}`,
  why: `why ${n}`,
  raisedBy: 'daemon',
  ...extra,
});

/** Raises `count` asks as `plugin-a` and returns their refs, oldest first. */
export async function seed(
  rig: AsksRig,
  count: number,
  make: (n: number) => Partial<RaiseInput> = () => ({}),
): Promise<string[]> {
  const refs: string[] = [];
  for (let n = 1; n <= count; n += 1) {
    counter += 1;
    const input = ask(n, make(n));
    // A ferret raises as itself; everyone else as a plugin.
    const api = rig.service().view(input.raisedBy === 'agent' ? (input.from as string) : 'plugin-a');
    refs.push(await api.raise(input, { requestId: `seed-${counter}` }));
  }
  return refs;
}

/** One committed transaction of the store's own: `statements` and the change `marks`, the way a real write moves the log. */
export async function write(
  rig: AsksRig,
  statements: readonly Statement[],
  marks: readonly { readonly id: string; readonly tombstone?: boolean }[] = [],
): Promise<void> {
  counter += 1;
  const done = await rig.db().mutate({
    request: {
      caller: SELF_CALLER,
      requestId: `find-test-${counter}`,
      digest: requestDigest(`t${counter}`),
      result: '{}',
    },
    statements,
    changes: marks.map(mark => ({ entity: 'ask', id: mark.id, tombstone: mark.tombstone ?? false })),
  });
  if (!done.ok) throw new Error(`write failed: ${done.error.kind}`);
}

const idOf = (ref: string): number => Number(ref.slice(1));

export const setState = (rig: AsksRig, ref: string, state: AskState): Promise<void> =>
  write(
    rig,
    [{ sql: 'UPDATE asks SET state = ?, version = version + 1 WHERE id = ?', params: [state, idOf(ref)] }],
    [{ id: ref }],
  );

export const noop = (): Statement => ({ sql: "UPDATE counters SET value = value WHERE name = 'ask-id'" });
