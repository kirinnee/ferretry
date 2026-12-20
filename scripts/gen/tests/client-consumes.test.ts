/** The daemon registry names what each package consumes: the plugin list's client-capability description is built on it. */
import { afterAll, expect, test } from 'bun:test';
import { type Fixture, fixture } from './fixture.ts';
import { buildModel, GENERATED, generateGlobal } from '../registries.ts';

const made: Fixture[] = [];
afterAll(() => {
  for (const f of made) f.dispose();
});

test('every package has a line, a consumer naming what it imports the contract of', async () => {
  const f = fixture(
    [
      { id: 'kernel', core: true, halves: false },
      { id: 'alpha', contract: 'export const A = 1;\n' },
      { id: 'beta', files: { 'daemon/use.ts': "import '@ferretry/plugin-alpha/contract';\n" } },
    ],
    { pending: ['alpha', 'beta'] },
  );
  made.push(f);
  const registry = generateGlobal(await buildModel(f.root)).get(GENERATED.plugins) ?? '';
  expect(registry).toContain('export const clientConsumes: Readonly<Record<string, readonly string[]>> = {');
  expect(registry).toContain('  "alpha": [],\n');
  expect(registry).toContain('  "beta": ["alpha"],\n');
});
