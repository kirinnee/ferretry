import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { heardInterrupt } from './adapters/interrupt.ts';
import { openOutFile } from './adapters/out-file.ts';
import { ownTerminal, wordOf } from './adapters/own-terminal.ts';
import { terminalLine } from './lib/terminal-line.ts';
import { remoteVerbs } from './lib/verbs.ts';

const after = (ms: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** Commands on worker computers (cli half): `fy remote mine|ask|run|read|stop|terminal`, for a ferret. */
export default implementCli(manifest, {
  build: ({ client, io }) => ({
    verbs: remoteVerbs({
      client,
      io,
      once: () => crypto.randomUUID().replaceAll('-', ''),
      openOutFile,
      heardInterrupt,
      terminalLine: async path => await terminalLine({ client, terminal: ownTerminal(), word: wordOf, after }, path),
    }),
  }),
});
