import type { FerretId } from '@ferretry/kernel/contract';
import type { BoardApi, TaskId } from '@ferretry/plugin-board/contract';
import { MAP_LIMITS } from '../../contract/index.ts';
import { type MapBook, MapRefusal, oneLine } from './book.ts';
import type { MapContent, MapKind, MapLine } from './line.ts';

/** `&F12`, `#T12`, `^A7` and `:nova` are how a sentence names a thing; the map's own ids have no sign. */
const bare = (id: string): string => id.trim().replace(/^[&#^:]/u, '');
const same = (one: string | undefined, other: string): boolean => one?.toLowerCase() === other.toLowerCase();

interface Found {
  readonly kind: MapKind;
  readonly line: MapLine;
}

const CAN_STEP: readonly MapKind[] = ['TASK', 'TOPIC', 'ITEM', 'JOB', 'HELPER'];

/** The writes of a map: a step is set for a thing that STANDS on it, so a wrong id is told at once and not kept for nobody. */
export class MapActs {
  constructor(
    private readonly book: MapBook,
    private readonly build: (ferret: FerretId) => Promise<MapContent>,
    private readonly board: () => Pick<BoardApi, 'card' | 'progress'> | undefined,
    private readonly now: () => string,
  ) {}

  #all(content: MapContent): readonly Found[] {
    return content.sections.flatMap(({ kind, lines }) => lines.map(line => ({ kind, line })));
  }

  async next(ferret: FerretId, raw: string, words: string): Promise<{ id: string; text?: string; replaced?: string }> {
    const text = oneLine(words, MAP_LIMITS.step, 'a next step');
    const content = await this.build(ferret);
    const all = this.#all(content);
    const id = bare(raw);
    const found = all.find(({ kind, line }) => CAN_STEP.includes(kind) && same(line.id, id));
    if (found === undefined)
      throw new MapRefusal(
        content.missing.length === 0
          ? `there is no ${id} on your map`
          : `there is no ${id} on your map, and a part of it could not be read: try again`,
      );
    const shown = found.line.id as string;
    if (found.kind === 'TASK') return { id: shown, ...(await this.#taskNext(ferret, shown as TaskId, text)) };
    const whole = content.missing.length === 0 && content.sections.every(({ more }) => more === undefined);
    const replaced = await this.book.step(
      ferret,
      found.line.key ?? shown,
      text,
      this.now(),
      whole ? new Set(all.flatMap(({ line }) => line.key ?? line.id ?? [])) : undefined,
    );
    return { id: shown, ...(text === '' ? {} : { text }), ...(replaced === undefined ? {} : { replaced }) };
  }

  /** A task's next step is the Board's: the map keeps no second one beside it. */
  async #taskNext(ferret: FerretId, id: TaskId, text: string): Promise<{ text?: string; replaced?: string }> {
    const board = this.board();
    const before = (await board?.card(id))?.progress?.next.trim();
    const written = await board?.progress(ferret, id, { next: text });
    if (written === undefined) throw new MapRefusal('the board did not answer: try again');
    if (!written.ok) throw new MapRefusal(written.error.message);
    return { ...(text === '' ? {} : { text }), ...(before === undefined || before === '' ? {} : { replaced: before }) };
  }

  async add(ferret: FerretId, words: string): Promise<string> {
    const text = oneLine(words, MAP_LIMITS.note, 'a note');
    if (text === '') throw new MapRefusal('say what the note is');
    return await this.book.note(ferret, text, this.now());
  }

  /** Closes a note, an owed reply or the end of a helper: what is over is the ferret's word, and a new letter brings its sender back. */
  async done(ferret: FerretId, raw: string): Promise<readonly string[]> {
    const id = bare(raw);
    if (/^n[1-9][0-9]*$/iu.test(id)) {
      const words = await this.book.closeNote(ferret, id.toUpperCase());
      if (words === undefined) throw new MapRefusal(`there is no open note ${id.toUpperCase()}`);
      return [`${id.toUpperCase()} closed: ${words}`];
    }
    const mine = this.#all(await this.build(ferret));
    const owed = mine.find(({ kind, line }) => kind === 'OWED' && same(line.name, id));
    const helper = mine.find(({ kind, line }) => kind === 'HELPER' && same(line.id, id));
    const over = helper !== undefined && helper.line.ended === true;
    const key = owed?.line.key ?? (over ? helper?.line.key : undefined);
    if (key === undefined) {
      if (helper !== undefined)
        throw new MapRefusal(
          `${helper.line.id as string} is still there and you owe it no reply: it leaves the map when it ends`,
        );
      throw new MapRefusal(
        `${id} is no note, no owed reply and no ended helper of yours. A task, a topic and an item leave the map when you close them where they live.`,
      );
    }
    await this.book.end(ferret, key, this.now());
    return [
      ...(owed === undefined ? [] : [`${owed.line.name}: no reply owed, until the next letter`]),
      ...(over ? [`${helper?.line.id as string}: its end is noted`] : []),
    ];
  }
}
