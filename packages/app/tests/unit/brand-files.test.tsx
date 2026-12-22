import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SVG_FILES } from '../../scripts/brand-files.tsx';

const repo = join(import.meta.dir, '..', '..', '..', '..');

describe('the brand files', () => {
  it('commits exactly the svg text `scripts/local/gen-brand.ts` writes (run it after changing a head drawing)', () => {
    const stale = Object.entries(SVG_FILES)
      .filter(([path, make]) => readFileSync(join(repo, path), 'utf8') !== `${make()}\n`)
      .map(([path]) => path);
    expect(stale).toEqual([]);
  });
});
