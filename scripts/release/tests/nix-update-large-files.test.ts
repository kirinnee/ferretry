/**
 * `scripts/release/nix-update.sh` and a ferret's large files: the rows both update scripts share (`large-files.ts`), on the made-up machine
 * of `nix-update-machine.ts`. A file of its own because a test file may take 30 s.
 */
import { afterEach, describe as describeAnywhere, test as testAnywhere } from 'bun:test';
import { largeFileRows, type Ran } from './large-files.ts';
import { cleanUp, machine } from './nix-update-machine.ts';

// The script refuses every other system before it does anything.
const describe = describeAnywhere.skipIf(process.platform !== 'linux');
const test = testAnywhere.skipIf(process.platform !== 'linux');

afterEach(cleanUp);

const ranOf = (ran: { readonly code: number; readonly out: string; readonly err: string }): Ran => {
  const text = `${ran.out}${ran.err}`;
  return { code: ran.code, text, last: text.trim().split('\n').at(-1) ?? '' };
};
largeFileRows(describe, test, options => {
  const it = machine(options?.freeKb === undefined ? {} : { freeKb: options.freeKb });
  return {
    home: it.home,
    roomBase: 0,
    update: () => ranOf(it.run(['update'])),
    back: () => ranOf(it.run(['back'], '\n')),
    failMove: it.failMove,
    restoreMove: it.restoreMove,
  };
});
