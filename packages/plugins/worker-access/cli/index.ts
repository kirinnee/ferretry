import { implementCli } from '@ferretry/kernel/manifest';
import { type Duration, milliseconds } from '@ferretry/std';
import manifest from '../manifest.ts';
import { heardInterrupt } from './adapters/interrupt.ts';
import { openOutFile } from './adapters/out-file.ts';
import { ownTerminal, wordOf } from './adapters/own-terminal.ts';
import { terminalLine } from './lib/terminal-line.ts';
import { remoteVerbs } from './lib/verbs.ts';

/** Runs it after so long, until the answer calls it off. */
const later =
  (sleep: (delay: Duration, signal?: AbortSignal) => Promise<void>) =>
  (ms: number, run: () => void): (() => void) => {
    const off = new AbortController();
    void sleep(milliseconds(ms), off.signal).then(
      () => {
        if (!off.signal.aborted) run();
      },
      () => undefined,
    );
    return () => off.abort();
  };

/** Commands on worker computers (cli half): `fy remote mine|ask|run|read|stop|terminal`, for a ferret. */
export default implementCli(manifest, {
  build: ({ client, io, sleep = async () => undefined }) => ({
    verbs: remoteVerbs({
      client,
      io,
      once: () => crypto.randomUUID().replaceAll('-', ''),
      openOutFile,
      heardInterrupt,
      terminalLine: async path =>
        await terminalLine({ client, terminal: ownTerminal(), word: wordOf, after: later(sleep) }, path),
    }),
  }),
});
