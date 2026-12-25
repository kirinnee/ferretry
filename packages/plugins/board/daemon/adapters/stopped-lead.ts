import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { endedAs, type StoppedLead } from '../lib/work/lead-stop.ts';

/** Whether a ferret runs, and if not, how it ended and who stopped it: one reading for every rule that asks. */
export const stoppedLead = async (
  ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes'>,
  ferret: string,
): Promise<'running' | StoppedLead> => {
  if ((await ferrets.list({ live: true })).some(each => (each.id as string) === ferret)) return 'running';
  const id = FerretIdSchema.safeParse(ferret);
  const record = id.success ? await ferrets.get(id.data) : undefined;
  return {
    ended: record === undefined ? 'gone' : endedAs(record.cause?.kind),
    // A read that fails tells nothing, as a record that cannot be read does: the owner is asked, once.
    causes: (id.success ? await ferrets.causes?.(id.data).catch(() => undefined) : undefined) ?? {
      kind: 'unavailable',
    },
  };
};
