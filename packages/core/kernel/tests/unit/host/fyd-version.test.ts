import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pkg from '../../../package.json' with { type: 'json' };
import { answerArguments } from '../../../host/arguments.ts';

const FYD = join(import.meta.dir, '../../../host/fyd.ts');

test('fyd reports the version of packages/core/kernel/package.json: no literal that bump.sh cannot stamp', () => {
  const source = readFileSync(FYD, 'utf8');
  expect(source).toMatch(/^const VERSION = pkg\.version;$/m);
  expect(source).toMatch(/^import pkg from '\.\.\/package\.json' with \{ type: 'json' \};$/m);
  expect(source).not.toMatch(/const VERSION = '/);
  // `fyd` hands that VERSION to the parser: what `--version` prints is what it is given (the real process is
  // `tests/integration/host/fyd-command-line.test.ts`'s).
  expect(source).toMatch(/version: VERSION/);
  expect(answerArguments(['--version'], { daemonName: 'fyd', clientName: 'fy', version: pkg.version })).toMatchObject({
    text: pkg.version,
  });
});
