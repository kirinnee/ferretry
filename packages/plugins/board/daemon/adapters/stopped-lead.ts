import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { endedAs, type StoppedLead } from '../lib/work/lead-stop.ts';

/**
 * Whether a ferret runs, and if not, how it ended and who stopped it: one reading for every rule that asks. It throws while nobody can tell: right after a start,
 * or when a record is damaged, "not found" does not mean gone.
 */
export const stoppedLead = async (
  ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>,
  ferret: string,
): Promise<'running' | StoppedLead> => {
  // Asked first: records that finish loading while the ferret is looked up may have missed it.
  const complete = (await ferrets.rosterComplete?.()) === true;
  if ((await ferrets.list({ live: true })).some(each => (each.id as string) === ferret)) return 'running';
  const id = FerretIdSchema.safeParse(ferret);
  const record = id.success ? await ferrets.get(id.data) : undefined;
  if (record === undefined && id.success && !complete) throw new Error('not all ferrets could be read yet');
  return {
    ended: record === undefined ? 'gone' : endedAs(record.cause?.kind),
    ...(record === undefined ? {} : { endedAt: record.stateAt }),
    // A read that fails tells nothing, as a record that cannot be read does: the owner is asked, once.
    causes: (id.success ? await ferrets.causes?.(id.data).catch(() => undefined) : undefined) ?? {
      kind: 'unavailable',
    },
  };
};
