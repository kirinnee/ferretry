import type { FerretSummary } from '../../../contract/index.ts';
import type { FerretTagMarks } from '../ferret-tags/index.ts';
import type { AgentPinService } from './service.ts';

/** A ferret as a pin-aware reader answers it: its summary, and `pinnedAt` while the owner has it pinned. */
export type PinnedFerret = Omit<FerretSummary, 'pinnedAt'> & { readonly pinnedAt?: string };

/** The ferret reader the pin mark wraps: the registry's list and its one-reference lookup. */
export interface FerretReader {
  list(): Promise<readonly FerretSummary[]>;
  get(reference: string): Promise<FerretSummary | undefined>;
}

/** The same reader, answering each ferret with its pin mark. */
export interface PinnedFerretReader {
  list(): Promise<readonly PinnedFerret[]>;
  get(reference: string): Promise<PinnedFerret | undefined>;
}

/** What is kept beside the records and stamped on a summary when it is read: the owner's pins, and the tags. */
export interface FerretMarks {
  readonly pinned: ReadonlyMap<string, string>;
  readonly tags: ReadonlyMap<string, FerretTagMarks>;
}

/**
 * Keeps the ferret a mark made from one input ferret, so the same input with the same marks answers the same object:
 * a reader that hands out the same object while nothing moved lets the layers above recognise an unchanged fleet.
 * Held weakly by the input, so a ferret that moves on takes its remembered output with it.
 */
function markMemo() {
  const made = new WeakMap<
    FerretSummary,
    { readonly pinnedAt?: string; readonly tags?: FerretTagMarks; readonly ferret: PinnedFerret }
  >();
  return (input: FerretSummary, pinnedAt: string | undefined, tags: FerretTagMarks | undefined): PinnedFerret => {
    const known = made.get(input);
    if (known !== undefined && known.pinnedAt === pinnedAt && known.tags === tags) return known.ferret;
    const ferret = { ...input, ...(pinnedAt === undefined ? {} : { pinnedAt }), ...tags };
    made.set(input, {
      ...(pinnedAt === undefined ? {} : { pinnedAt }),
      ...(tags === undefined ? {} : { tags }),
      ferret,
    });
    return ferret;
  };
}

/**
 * The one way a pin and the tags are stamped on a summary: the same input with the same marks answers the same object. The
 * fleet read, a reader that is asked for a list (`withPinned`) and a source that is read synchronously (Device Sync) all mark
 * through it, so there is no second way to stamp.
 */
export function ferretMarker(): (ferret: FerretSummary, marks: FerretMarks) => PinnedFerret {
  const memo = markMemo();
  return (ferret, { pinned, tags }) => {
    const [pinnedAt, tagged] = [pinned.get(ferret.id), tags.get(ferret.id)];
    return pinnedAt === undefined && tagged === undefined ? ferret : memo(ferret, pinnedAt, tagged);
  };
}

/**
 * Puts `pinnedAt` on the ferrets the owner pinned and the tags on those that have some, and leaves every other one as it is.
 *
 * It wraps the ferret reader, like the other derived marks, so the pin can ride the fleet list to every device the
 * owner has open without a request of its own. A pin list that cannot be read is "nothing pinned": the mark is a
 * preference, and a roster that fails to load because of it would be the worse defect.
 */
export function withPinned(
  reader: FerretReader,
  pins: Pick<AgentPinService, 'pinnedAt'>,
  tags: () => Promise<FerretMarks['tags']> = async () => new Map(),
): PinnedFerretReader {
  const mark = ferretMarker();
  const pinned = async (): Promise<FerretMarks> => ({
    pinned: await pins.pinnedAt().catch((): ReadonlyMap<string, string> => new Map()),
    tags: await tags(),
  });
  return {
    list: async () => {
      const [ferrets, marks] = await Promise.all([reader.list(), pinned()]);
      return ferrets.map(ferret => mark(ferret, marks));
    },
    get: async reference => {
      const [ferret, marks] = await Promise.all([reader.get(reference), pinned()]);
      return ferret === undefined ? undefined : mark(ferret, marks);
    },
  };
}
