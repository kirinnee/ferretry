/**
 * `scripts/release/update.sh` and a ferret's large files: the rows both update scripts share (`large-files.ts`), on the made-up machine
 * of `update-machine.ts`. A file of its own because a test file may take 30 s.
 */
import { afterEach, describe as describeAnywhere, test as testAnywhere } from 'bun:test';
import { largeFileRows, type Ran } from './large-files.ts';
import { cleanUp, machine } from './update-machine.ts';

// The script refuses every other system before it does anything.
const describe = describeAnywhere.skipIf(process.platform !== 'linux');
const test = testAnywhere.skipIf(process.platform !== 'linux');

afterEach(cleanUp);

largeFileRows(describe, test, options => {
  const it = machine({ ferrets: {}, ...(options?.freeKb === undefined ? {} : { freeKb: options.freeKb }) });
  const ranOf = (ran: { readonly code: number | null; readonly said: string; readonly last: string }): Ran => ({
    code: ran.code ?? -1,
    text: ran.said,
    last: ran.last,
  });
  return {
    home: it.home,
    // The 3 GB the installer asks for on top of twice the data.
    roomBase: 3_145_728,
    update: () => ranOf(it.run()),
    back: () => ranOf(it.back()),
    failMove: it.failMove,
    restoreMove: it.restoreMove,
  };
});
