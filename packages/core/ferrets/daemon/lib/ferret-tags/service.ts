import { type FerretTagsDocument, MAX_FERRET_TAGS, type StoredFerretTag } from '../../../contract/index.ts';
import type { SerialExecutor } from '../ports.ts';
import { type FerretTagMarks, FerretTagError, type FerretTagRepository, type TagSetter } from './types.ts';

const QUEUE = 'ferret-tags';
const NONE: ReadonlyMap<string, FerretTagMarks> = new Map();

const marksOf = (stored: readonly StoredFerretTag[]): FerretTagMarks => {
  const byAgents = stored.filter(each => each.by === 'agent').map(each => each.tag);
  return { tags: stored.map(each => each.tag), ...(byAgents.length === 0 ? {} : { tagsByAgents: byAgents }) };
};

/** What the tags of one ferret become, or the refusal; `undefined` when nothing changes. */
function changed(
  before: readonly StoredFerretTag[],
  change: { readonly add: readonly string[]; readonly remove: readonly string[] },
  setter: TagSetter,
  at: StoredFerretTag['at'],
): StoredFerretTag[] | undefined {
  const agent = setter.by === 'agent';
  const held = before.find(each => change.remove.includes(each.tag) && agent && each.by !== 'agent');
  if (held !== undefined)
    throw new FerretTagError('owner', `the tag ${held.tag} was set by a person, and only a person takes it away`);
  const next: StoredFerretTag[] = before
    .filter(each => !change.remove.includes(each.tag))
    // A word an agent set becomes the person's when a person sets it; every other repeat changes nothing.
    .map(each =>
      !agent && each.by === 'agent' && change.add.includes(each.tag) ? { tag: each.tag, at, ...setter } : each,
    );
  for (const tag of change.add) if (!next.some(each => each.tag === tag)) next.push({ tag, at, ...setter });
  if (next.length > MAX_FERRET_TAGS)
    throw new FerretTagError('full', `a ferret carries at most ${MAX_FERRET_TAGS} tags; remove one first`);
  return next.length === before.length && next.every((each, index) => each === before[index]) ? undefined : next;
}

/**
 * The tags of every ferret on this machine. It holds no list of its own: every call reads what is stored and every change
 * writes it back through one queue, so two changes at once both land. The caller names a ferret that exists and has decided
 * who may change it; WHO SET a word is this service's to keep.
 */
export class FerretTagService {
  private made: { readonly from: FerretTagsDocument; readonly marks: ReadonlyMap<string, FerretTagMarks> } | undefined;
  /** What was read or written last, for {@link byPeople}; nothing before the first read and when it cannot be read. */
  private known: FerretTagsDocument | undefined;
  /** Counts the writes, begun and ended: a read that one of them overtook says nothing any more. */
  private writes = 0;

  constructor(
    private readonly repository: FerretTagRepository,
    private readonly clock: { now(): StoredFerretTag['at'] },
    private readonly executor: SerialExecutor,
    /** The ferret is deleted for good: its entry is dropped at the next change of any ferret's tags. */
    private readonly deleted: (ferret: string) => boolean,
  ) {}

  /** Ferret id → what a reader is told of its tags. A file that cannot be read shows none; nothing is written for it. */
  async marks(): Promise<ReadonlyMap<string, FerretTagMarks>> {
    const from = await this.load().catch(() => undefined);
    if (from === undefined) return NONE;
    if (this.made?.from !== from)
      this.made = { from, marks: new Map(Object.entries(from.ferrets).map(([id, stored]) => [id, marksOf(stored)])) };
    return this.made.marks;
  }

  /** The tags a person set on this ferret and the device they set each from, from memory and without waiting; none in doubt. */
  byPeople(ferret: string): readonly { readonly tag: string; readonly device?: string }[] {
    const ferrets = this.known?.ferrets ?? {};
    return (Object.hasOwn(ferrets, ferret) ? (ferrets[ferret] ?? []) : []).flatMap(each =>
      each.by === 'agent' ? [] : [{ tag: each.tag, ...(each.by === 'device' ? { device: each.device } : {}) }],
    );
  }

  private async load(): Promise<FerretTagsDocument> {
    const at = this.writes;
    try {
      const read = await this.repository.load();
      if (at === this.writes) this.known = read;
      return read;
    } catch (error) {
      this.known = undefined;
      throw error;
    }
  }

  private async save(document: FerretTagsDocument): Promise<void> {
    this.writes += 1;
    // While it is being written, and when that fails, nobody can say which of the two stands.
    this.known = undefined;
    await this.repository.save(document);
    this.writes += 1;
    this.known = document;
  }

  /** Adds and removes tags of one ferret, all of it or nothing. A change that changes nothing writes nothing. */
  async change(
    ferret: string,
    { add = [], remove = [] }: { readonly add?: readonly string[]; readonly remove?: readonly string[] },
    setter: TagSetter,
  ): Promise<void> {
    await this.executor.run(QUEUE, async () => {
      // A file that is there and cannot be read is never written over: every other ferret's tags are in it.
      const { ferrets } = await this.load().catch(() => {
        throw new FerretTagError('unreadable', 'the tags on this machine cannot be read now, so nothing was changed');
      });
      const next = changed(ferrets[ferret] ?? [], { add, remove }, setter, this.clock.now());
      if (next === undefined) return;
      const kept = Object.entries(ferrets).filter(([id]) => id !== ferret && !this.deleted(id));
      await this.save({
        ferrets: Object.fromEntries([...kept, ...(next.length === 0 ? [] : [[ferret, next] as const])]),
      });
    });
  }
}
