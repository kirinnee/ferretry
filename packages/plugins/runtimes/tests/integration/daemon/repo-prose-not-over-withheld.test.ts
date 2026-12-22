/**
 * The nets that withhold a component's text read every `docs/**` markdown file of this repository, and withhold no
 * line the write rule accepts (two nets: the instructions/hooks net and the component-text net). The shape cases of
 * both live in `tests/unit/daemon/net-text-values.test.ts` and `net-component-text.test.ts`; the walk over the whole
 * repository is here because it reads about two thousand real files (about 6 s each), which no unit test may.
 */
import { describe, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Glob } from 'bun';
import should from 'should';
import { findFlagSecrets, rawTextHoldsSecret } from '@ferretry/std/credential-words';
import { WITHHELD_LINE } from '../../../daemon/lib/service/catalog.ts';
import { shownFor } from '../../unit/daemon/redact-support.ts';
import { instructionsShown } from '../../support/text-values-support.ts';

const root = join(import.meta.dir, '../../../../../..');

describe('the nets withhold nothing the write rule accepts', () => {
  it('should withhold no line of the repo prose that the write rule accepts (instructions net)', () => {
    // Arrange
    const files = [
      ...new Glob('docs/**/*.md').scanSync({ cwd: root }),
      ...['CLAUDE.md', 'AGENTS.md'].filter(file => existsSync(join(root, file))),
    ];
    let lines = 0;
    const overWithheld: string[] = [];

    // Act
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8');
      const shown = instructionsShown(text, true).text.split('\n');
      const units = text.split('\n');
      units.forEach((unit, at) => {
        lines += 1;
        if (shown[at] !== WITHHELD_LINE) return;
        const line = unit.replace(/\r$/u, '');
        const words = (units[at - 1] ?? '').trimEnd().split(/\s+/u);
        const last = words.at(-1) ?? '';
        const refusedHere =
          rawTextHoldsSecret(line) ||
          findFlagSecrets({ text: line }).length > 0 ||
          (last !== '' && findFlagSecrets({ text: `${last}\n${line}` }).length > 0);
        if (!refusedHere) overWithheld.push(`${file}:${String(at + 1)}`);
      });
    }

    // Assert
    should(lines).be.above(1000);
    should(overWithheld).deepEqual([]);
  }, 60_000);

  it('should withhold nothing in the repo prose that the write rule accepts (component-text net)', () => {
    // Arrange
    const files = [...new Glob('docs/**/*.md').scanSync({ cwd: root }), 'CLAUDE.md'];
    let lines = 0;
    const overWithheld: string[] = [];

    // Act
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8');
      const shown = shownFor(text).text.split('\n');
      text.split('\n').forEach((line, at) => {
        lines += 1;
        // The write rule reads an instructions text two ways: as lines of text, and as a value (the flag rule).
        const unit = line.replace(/\r$/u, '');
        if (shown[at] === WITHHELD_LINE && !rawTextHoldsSecret(unit) && findFlagSecrets({ text: unit }).length === 0)
          overWithheld.push(`${file}:${String(at + 1)}`);
      });
    }

    // Assert
    should(lines).be.above(1000);
    should(overWithheld).deepEqual([]);
  }, 60_000);
});
