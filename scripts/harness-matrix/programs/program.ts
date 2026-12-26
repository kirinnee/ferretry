/** What a program file says: how to start one real program at a made-up company, with no login. */
import type { ModelServer, Wire } from '../model.ts';
import type { World } from '../world.ts';

export interface Program {
  /** The name in the table. */
  readonly id: 'claude-code' | 'codex';
  /** The harness id the daemon knows it by. */
  readonly harness: 'claude-code' | 'codex';
  readonly wire: Wire;
  /** The file name the daemon finds on the PATH. */
  readonly binaryName: 'claude' | 'codex';
  /** Where the real program lives on a test server, when nothing in the environment says. */
  readonly defaultBinary: () => string;
  /** The profile file (under `config/`) of a runtime. */
  readonly profileFile: (runtime: string) => string;
  /** Writes the program's own made-up company and sign-in-free setup, makes the runtime; returns the runtime's name. */
  readonly prepare: (world: World, model: ModelServer) => Promise<string>;
  /** The profile's instruction file name as the program reads it, for a step that looks at the launch home. */
  readonly rulesFile: string;
  /** The user's shell files the program reads before it runs a command (where another `fy` may be put first). */
  readonly shellFilesRead: readonly string[];
  /** The version the program must report with `--version` (a substring), or the run is refused: a table is of ONE program version. */
  readonly expectedVersion: string;
  /**
   * Steps (rows) this program cannot be asked, with the reason. FIXED HERE, before any run, and never set by a step: a row the program
   * declares "n/a, because …" is printed beside the green count and does not fail the exit; any other row that is not run does.
   * `judge.test.ts` pins the list, so a new entry needs a change somebody reads.
   */
  readonly notApplicable: Readonly<Record<string, string>>;
}
