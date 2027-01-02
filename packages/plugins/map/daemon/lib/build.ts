import type { FerretId } from '@ferretry/kernel/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { type MapFile, NO_MAP_FILE } from '../../contract/index.ts';
import type { MapContent, MapMissing, MapRule, MapSection } from './line.ts';
import type { MapAsk, MapSource } from './source.ts';

/** What one source has to answer in: the command that asks waits 2.5 s for all of them, side by side. */
export const SOURCE_MS = 1_800;

export interface MapBuilderPorts {
  readonly nameOf: (ferret: FerretId) => Promise<string | undefined>;
  /** Absent: rules are off here, and the map says no word of them. */
  readonly rulesOf: NonNullable<AsksApiV2['rulesOf']> | undefined;
  readonly own: (ferret: FerretId) => Promise<MapFile>;
  readonly sources: readonly MapSource[];
  readonly nowMs: () => number;
  /** Calls `late` after that many ms; answers how to call it off. */
  readonly after: (ms: number, late: () => void) => () => void;
  readonly failed: (kind: string, error: unknown) => void;
}

const LATE = 'it did not answer in time';
const UNREAD = 'it could not be read';

type Outcome<Value> = { readonly ok: true; readonly value: Value } | { readonly ok: false; readonly why: string };

const ruleOf =
  (inForce: boolean) =>
  ({ id, words }: { readonly id: string; readonly words: string }): MapRule => ({
    id,
    words,
    inForce,
  });

/**
 * ONE MAP OUT OF THE RECORDS, never out of an earlier map or a summary, so nothing on it can fade. Every owner is asked at the same time and each for
 * itself: one that throws or is late is NAMED as missing, and the rest stands.
 */
export class MapBuilder {
  constructor(private readonly ports: MapBuilderPorts) {}

  async #within<Value>(kind: string, read: () => Promise<Value>): Promise<Outcome<Value>> {
    return await new Promise(resolve => {
      const callOff = this.ports.after(SOURCE_MS, () => {
        this.ports.failed(kind, new Error(LATE));
        resolve({ ok: false, why: LATE });
      });
      Promise.resolve()
        .then(read)
        .then(
          value => {
            callOff();
            resolve({ ok: true, value });
          },
          (error: unknown) => {
            callOff();
            this.ports.failed(kind, error);
            resolve({ ok: false, why: UNREAD });
          },
        );
    });
  }

  async build(ferret: FerretId): Promise<MapContent> {
    const { nameOf, rulesOf, own, sources, nowMs } = this.ports;
    const at = nowMs();
    const [name, mine] = await Promise.all([
      nameOf(ferret).catch(() => undefined),
      this.#within('NOTE', async () => await own(ferret)),
    ]);
    const ask: MapAsk = { ferret, own: mine.ok ? mine.value : NO_MAP_FILE, nowMs: at };
    const [rules, read] = await Promise.all([
      rulesOf === undefined ? undefined : this.#within('RULE', async () => await rulesOf(ferret)),
      Promise.all(
        sources.map(async source => ({
          kind: source.kind,
          answer: await this.#within(source.kind, async () => await source.read(ask)),
        })),
      ),
    ]);
    const damaged = rules?.ok === true && rules.value.damaged !== undefined;
    const notes: MapSection = {
      kind: 'NOTE',
      lines: ask.own.notes.map(note => ({ id: note.id, name: note.text, touched: Date.parse(note.at) })),
    };
    const missing: MapMissing[] = [
      ...(rules?.ok === false ? [{ kind: 'RULE' as const, why: rules.why }] : []),
      ...(damaged ? [{ kind: 'RULE' as const, why: 'their file is damaged' }] : []),
      ...read.flatMap(({ kind, answer }) => (answer.ok ? [] : [{ kind, why: answer.why }])),
      ...(mine.ok ? [] : [{ kind: 'NOTE' as const, why: 'your notes and next steps could not be read' }]),
    ];
    return {
      ferret: name ?? ferret,
      at,
      rules:
        rules?.ok === true && !damaged
          ? [...rules.value.inForce.map(ruleOf(true)), ...rules.value.waiting.map(ruleOf(false))]
          : undefined,
      sections: [
        ...read.flatMap(({ answer }) => (answer.ok && answer.value !== undefined ? [answer.value] : [])),
        ...(mine.ok ? [notes] : []),
      ],
      missing,
    };
  }
}

/** How long the parts of one build are handed out: the commands of one compaction start side by side. */
export const BUILD_HELD_MS = 15_000;

/** The commands of one compaction read ONE build, so no line can stand in two parts or in none. */
export class HeldBuilds<Built> {
  readonly #held = new Map<string, { readonly at: number; readonly built: Promise<Built> }>();

  constructor(
    private readonly build: (ferret: FerretId) => Promise<Built>,
    private readonly nowMs: () => number,
  ) {}

  async of(ferret: FerretId): Promise<Built> {
    const now = this.nowMs();
    for (const [key, { at }] of this.#held) if (now - at > BUILD_HELD_MS) this.#held.delete(key);
    const known = this.#held.get(ferret);
    if (known !== undefined) return await known.built;
    const built = this.build(ferret);
    this.#held.set(ferret, { at: now, built });
    // One that failed is no answer for the next one who asks.
    built.catch(() => this.#held.delete(ferret));
    return await built;
  }
}
