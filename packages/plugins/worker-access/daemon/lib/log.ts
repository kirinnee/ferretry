import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import {
  COMMAND_LOG_MAX_BYTES,
  type CommandLine,
  type CommandRow,
  type PageLine,
  WorkerCommandsLog,
  WorkerPagesLog,
} from '../../contract/index.ts';

/** The most lines one read of the list goes back. */
const TAIL_LINES = 20_000;
type Line = CommandLine | PageLine;

/**
 * What was sent to a worker, in two files for each: its commands and live terminals, and its web pages. A first line is written BEFORE anything
 * leaves, so what can not be written down does not run. Past the bound the older half of a file goes. A person reads both as one list.
 */
export class CommandLog {
  readonly #turn = new Map<string, Promise<unknown>>();

  constructor(private readonly state: Pick<StatePort, 'append' | 'lines' | 'write'>) {}

  async add(worker: string, line: CommandLine): Promise<void> {
    await this.#add(WorkerCommandsLog, worker, line);
  }

  async addPage(worker: string, line: PageLine): Promise<void> {
    await this.#add(WorkerPagesLog, worker, line);
  }

  /** The newest first, `most` of them, older than `before` when it names one. */
  async rows(
    worker: string,
    most: number,
    before?: string,
  ): Promise<{ readonly rows: CommandRow[]; readonly more: boolean }> {
    const files = [await this.#lines<Line>(WorkerCommandsLog, worker), await this.#lines<Line>(WorkerPagesLog, worker)];
    const lines = files.flatMap(each => each.slice(-TAIL_LINES));
    const ends = new Map(lines.flatMap(line => (line.line === 'over' ? [[line.run, line.end] as const] : [])));
    const sent = lines
      .flatMap(line => (line.line === 'over' ? [] : [line]))
      .reverse()
      .sort((one, other) => other.at - one.at);
    const from = before === undefined ? 0 : sent.findIndex(line => line.run === before) + 1;
    return {
      rows: sent.slice(from, from + most).map(line => {
        const { run, at, ferret, ferretName } = line;
        const end = ends.get(run);
        return {
          run,
          at,
          ferret,
          ferretName,
          command: line.line === 'sent' ? line.command : [],
          ...(line.line === 'opened' ? { terminal: line.terminal } : {}),
          ...(line.line === 'page' ? { page: line.page } : line.dir === undefined ? {} : { dir: line.dir }),
          ...(end === undefined ? {} : { end }),
        };
      }),
      more: sent.length > from + most,
    };
  }

  async #add<Shape extends Line>(file: StateFileDef<string, Shape>, worker: string, line: Shape): Promise<void> {
    await this.#inTurn(`${file.name}/${worker}`, async () => {
      const at = await this.state.append(file, line, worker);
      if (at.offset + at.length > COMMAND_LOG_MAX_BYTES) await this.#halve(file, worker);
    });
  }

  async #lines<Shape extends Line>(file: StateFileDef, worker: string): Promise<Shape[]> {
    const lines: Shape[] = [];
    for await (const line of this.state.lines(file, worker)) lines.push(line as Shape);
    return lines;
  }

  async #halve(file: StateFileDef, worker: string): Promise<void> {
    const lines = await this.#lines(file, worker);
    let bytes = 0;
    let from = lines.length;
    while (from > 0) {
      bytes += Buffer.byteLength(JSON.stringify(lines[from - 1])) + 1;
      if (bytes > COMMAND_LOG_MAX_BYTES / 2) break;
      from -= 1;
    }
    await this.state.write(file, lines.slice(from) as never, worker);
  }

  async #inTurn(of: string, work: () => Promise<void>): Promise<void> {
    const before = this.#turn.get(of) ?? Promise.resolve();
    const mine = before.then(work, work);
    this.#turn.set(
      of,
      mine.catch(() => undefined),
    );
    await mine;
  }
}
