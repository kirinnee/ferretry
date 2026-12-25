import {
  PLACE_LIMITS,
  PlaceBorderSchema,
  type PlaceBorderFor,
  type PlacePlan,
  PlacePlanLineSchema,
  type PlaceSaid,
  PlaceSegmentSchema,
  PlaceSentenceSchema,
  type PlaceSource,
  PlaceTagSchema,
  type PlaceThing,
  type PlacesApi,
  type ShownPlanLine,
  type ShownSegment,
  type ShownTag,
  placeKey,
} from '../../contract/places.ts';

export interface PlacesReaderDeps {
  /** What the plugins contribute, in their order, asked afresh each time (none when none is on). */
  readonly sources: () => readonly { readonly id: string; readonly item: PlaceSource }[];
  /** Runs `fire` after `ms`; the answer stops it. */
  readonly after: (ms: number, fire: () => void) => () => void;
  readonly warn: (text: string) => void;
}

interface Told<T> {
  readonly id: string;
  readonly value: T;
}

/** A part a source answered, when it has the shape asked for: `undefined` is nothing to say, anything else is dropped and told in the log. */
type Read<T> = (raw: unknown) => { readonly success: true; readonly data: T } | { readonly success: false };

/**
 * THE READER OF THE GENERAL PLACES: every plugin's part of a thing, all asked at once and waited for together, never longer than
 * `PLACE_LIMITS.waitMs`. Nothing here throws: a source that fails, is late or answers a wrong shape has nothing to say, and the log names it,
 * once until it answers well again.
 */
export class PlacesReader implements PlacesApi {
  readonly #told = new Set<string>();

  constructor(private readonly deps: PlacesReaderDeps) {}

  #complain(id: string, what: string): void {
    if (this.#told.has(id)) return;
    this.#told.add(id);
    this.deps.warn(`places: what "${id}" adds is left out: ${what}`);
  }

  /** What each source answers to `ask` within the one wait, in the order of the sources. */
  async #gather<T>(ask: (source: PlaceSource) => Promise<T> | undefined): Promise<readonly Told<T>[]> {
    const asked = this.deps.sources().flatMap(({ id, item }) => {
      try {
        const answer = ask(item);
        return answer === undefined ? [] : [{ id, answer }];
      } catch (error) {
        this.#complain(id, String(error));
        return [];
      }
    });
    if (asked.length === 0) return [];
    let stop = (): void => undefined;
    const late = new Promise<'late'>(resolve => {
      stop = this.deps.after(PLACE_LIMITS.waitMs, () => resolve('late'));
    });
    try {
      const all = await Promise.all(
        asked.map(async ({ id, answer }): Promise<readonly Told<T>[]> => {
          const told = await Promise.race([
            // A plugin that answers at once, with no promise, is heard too.
            Promise.resolve(answer).then(
              value => ({ value }),
              (error: unknown) => ({ error }),
            ),
            late,
          ]);
          if (told === 'late') this.#complain(id, `it took longer than ${String(PLACE_LIMITS.waitMs)} ms`);
          else if ('error' in told) this.#complain(id, String(told.error));
          else return [{ id, value: told.value }];
          return [];
        }),
      );
      return all.flat();
    } finally {
      stop();
    }
  }

  #read<T>(id: string, raw: unknown, read: Read<T>): readonly T[] {
    if (raw === undefined) return [];
    const part = read(raw);
    if (part.success) {
      this.#told.delete(id);
      return [part.data];
    }
    this.#complain(id, 'it has not the shape of its place');
    return [];
  }

  async tags(things: readonly PlaceThing[]): Promise<ReadonlyMap<string, readonly ShownTag[]>> {
    const asked = things.slice(0, PLACE_LIMITS.things);
    if (asked.length === 0) return new Map();
    const told = await this.#gather(source => source.tags?.(asked));
    const shown = new Map<string, ShownTag[]>();
    for (const { id, value } of told) {
      for (const key of new Set(asked.map(placeKey))) {
        for (const tag of this.#read(id, value instanceof Map ? value.get(key) : null, raw =>
          PlaceTagSchema.safeParse(raw),
        ))
          shown.set(key, [...(shown.get(key) ?? []), { by: id, ...tag }]);
      }
    }
    return shown;
  }

  async segments(thing: PlaceThing): Promise<readonly ShownSegment[]> {
    const told = await this.#gather(source => source.segment?.(thing));
    return told.flatMap(({ id, value }) =>
      this.#read(id, value, raw => PlaceSegmentSchema.safeParse(raw)).map(segment => ({ by: id, ...segment })),
    );
  }

  async planLines(plan: PlacePlan): Promise<readonly ShownPlanLine[]> {
    const told = await this.#gather(source => source.planLines?.(plan));
    return told.flatMap(({ id, value }) =>
      this.#read(id, value, raw => PlacePlanLineSchema.array().max(PLACE_LIMITS.planLines).safeParse(raw))
        .flat()
        .map(line => ({ by: id, ...line })),
    );
  }

  async border(thing: PlaceThing, reader: PlaceBorderFor): Promise<string | undefined> {
    const told = await this.#gather(source => source.border?.(thing, reader));
    const texts = told.flatMap(({ id, value }) => this.#read(id, value, raw => PlaceBorderSchema.safeParse(raw)));
    const kept: string[] = [];
    let left: number = PLACE_LIMITS.bordersBytes;
    for (const text of texts) {
      const size = new TextEncoder().encode(text).length;
      if (size > left) break;
      kept.push(text.trim());
      left -= size;
    }
    return kept.length === 0 ? undefined : kept.join('\n\n');
  }

  async says(said: PlaceSaid): Promise<readonly string[]> {
    const told = await this.#gather(source => source.says?.(said));
    return told.flatMap(({ id, value }) => this.#read(id, value, raw => PlaceSentenceSchema.safeParse(raw)));
  }
}
