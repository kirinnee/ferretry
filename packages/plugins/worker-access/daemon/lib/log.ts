import type { StatePort } from '@ferretry/kernel/contract';
import { COMMAND_LOG_MAX_BYTES, type CommandLine, type CommandRow, WorkerCommandsLog } from '../../contract/index.ts';

/** The most lines one read of the list goes back. */
const TAIL_LINES = 20_000;

/**
 * Every command sent to a worker, in a file for each worker. Its first line is written BEFORE the command leaves, so what can not be written
 * down does not run. Past the bound the older half goes.
 */
export class CommandLog {
  readonly #turn = new Map<string, Promise<unknown>>();

  constructor(private readonly state: Pick<StatePort, 'append' | 'lines' | 'write'>) {}

  async add(worker: string, line: CommandLine): Promise<void> {
    await this.#inTurn(worker, async () => {
      const at = await this.state.append(WorkerCommandsLog, line, worker);
      if (at.offset + at.length > COMMAND_LOG_MAX_BYTES) await this.#halve(worker);
    });
  }

  /** The newest first, `most` of them, older than `before` when it names one. */
  async rows(
    worker: string,
    most: number,
    before?: string,
  ): Promise<{ readonly rows: CommandRow[]; readonly more: boolean }> {
    const lines = (await this.#lines(worker)).slice(-TAIL_LINES);
    const ends = new Map(lines.flatMap(line => (line.line === 'over' ? [[line.run, line.end] as const] : [])));
    const sent = lines.flatMap(line => (line.line === 'over' ? [] : [line])).reverse();
    const from = before === undefined ? 0 : sent.findIndex(line => line.run === before) + 1;
    return {
      rows: sent.slice(from, from + most).map(line => {
        const { run, at, ferret, ferretName, dir } = line;
        const end = ends.get(run);
        return {
          run,
          at,
          ferret,
          ferretName,
          ...(line.line === 'sent' ? { command: line.command } : { command: [], terminal: line.terminal }),
          ...(dir === undefined ? {} : { dir }),
          ...(end === undefined ? {} : { end }),
        };
      }),
      more: sent.length > from + most,
    };
  }

  async #lines(worker: string): Promise<CommandLine[]> {
    const lines: CommandLine[] = [];
    for await (const line of this.state.lines(WorkerCommandsLog, worker)) lines.push(line);
    return lines;
  }

  async #halve(worker: string): Promise<void> {
    const lines = await this.#lines(worker);
    let bytes = 0;
    let from = lines.length;
    while (from > 0) {
      bytes += Buffer.byteLength(JSON.stringify(lines[from - 1])) + 1;
      if (bytes > COMMAND_LOG_MAX_BYTES / 2) break;
      from -= 1;
    }
    await this.state.write(WorkerCommandsLog, lines.slice(from) as never, worker);
  }

  async #inTurn(worker: string, work: () => Promise<void>): Promise<void> {
    const before = this.#turn.get(worker) ?? Promise.resolve();
    const mine = before.then(work, work);
    this.#turn.set(
      worker,
      mine.catch(() => undefined),
    );
    await mine;
  }
}
