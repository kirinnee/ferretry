import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { heardInterrupt } from './adapters/interrupt.ts';
import { openOutFile } from './adapters/out-file.ts';
import { remoteVerbs } from './lib/verbs.ts';

/** Commands on worker computers (cli half): `fy remote mine|ask|run|read|stop`, for a ferret. */
export default implementCli(manifest, {
  build: ({ client, io }) => ({
    verbs: remoteVerbs({
      client,
      io,
      once: () => crypto.randomUUID().replaceAll('-', ''),
      openOutFile,
      heardInterrupt,
    }),
  }),
});
