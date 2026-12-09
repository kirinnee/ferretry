import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The v2 contract stands alone: no file under `contract/v2/` (nor the conformance suite) reads the v1 barrel
 * (`contract/index.ts`), the train's bridge or the daemon. A1 deleted the v1 engine; v2 must not lean on what is left.
 */
const root = new URL('../../contract/', import.meta.url).pathname;
const files = [
  ...readdirSync(join(root, 'v2')).map(name => join(root, 'v2', name)),
  join(root, 'testing', 'v2.ts'),
].filter(path => path.endsWith('.ts'));

test('no v2 file imports the v1 barrel, the bridge or the daemon', () => {
  expect(files.length).toBeGreaterThan(8);
  for (const path of files) {
    const imports = [...readFileSync(path, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/gu)].map(
      match => match[1] as string,
    );
    const bad = imports.filter(
      target => /(^|\/)\.\.\/index(\.ts)?$/u.test(target) || /v2-bridge|\/daemon\//u.test(target),
    );
    expect({ path, bad }).toEqual({ path, bad: [] });
  }
});
