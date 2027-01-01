/**
 * A ROUTE THAT ONLY A FERRET CALLS (`RouteDescriptor.ferretOnly`) closes no open page: it stays out of the contract number. The rows hold what makes that
 * right: the mark stands on the routes named here alone, no app names their address, and every other route counts as before. That their handlers refuse a
 * person is held in `packages/core/gate/tests/unit/daemon/ferret-only-routes.test.ts`.
 */
import { afterAll, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Fixture, fixture, type FixturePackage, routeDecl, SDK } from './fixture.ts';
import { loadToJsonSchema, surfaceOf } from '../lib/hashes.ts';
import { loadManifests, loadWorkspace } from '../lib/workspace.ts';
import { buildModel } from '../registries.ts';

const ROOT = resolve(import.meta.dir, '../../..');
const ws = loadWorkspace(ROOT);
const { loaded } = await loadManifests(ws);
const MARKED = ['POST /v1/bypass'];

const made: Fixture[] = [];
afterAll(() => {
  for (const f of made) f.dispose();
});

test('the mark stands on these routes alone, each with its reason, and on no other route as an empty field', () => {
  const routes = loaded.flatMap(({ manifest }) => manifest.actions?.routes ?? []);
  const withField = routes.filter(route => 'ferretOnly' in route);
  expect(withField.map(route => route.key)).toEqual(MARKED);
  for (const route of withField) {
    expect(route.ferretOnly?.trim().length).toBeGreaterThan(20);
    // Every caller reaches the handler, which says its own no to a person.
    expect(route.caller).toBe('any');
  }
});

test('the number of each real package is the one it has without its marked routes', async () => {
  const toJsonSchema = await loadToJsonSchema();
  for (const subsystem of loaded) {
    const { manifest } = subsystem;
    const routes = manifest.actions?.routes ?? [];
    const others = routes.filter(route => !MARKED.includes(route.key));
    if (others.length === routes.length) continue;
    const without = { ...subsystem, manifest: { ...manifest, actions: { ...manifest.actions, routes: others } } };
    expect(await surfaceOf(ws, subsystem, toJsonSchema)).toEqual(
      await surfaceOf(ws, without as typeof subsystem, toJsonSchema),
    );
    // Every other route is still in it.
    expect(JSON.stringify(await surfaceOf(ws, subsystem, toJsonSchema)).match(/"key":"[A-Z]+ \//gu)?.length).toBe(
      others.length + (manifest.actions?.sockets?.length ?? 0) + (manifest.actions?.memberRoutes?.length ?? 0),
    );
  }
});

test('a marked route added or changed keeps the number; any other route moves it', async () => {
  const alpha = (...routes: string[]): FixturePackage => ({
    id: 'alpha',
    manifestImports: `import { route } from '${SDK}';`,
    manifest: `  actions: { routes: [${routes.join(', ')}] },`,
  });
  const number = async (...routes: string[]) => {
    const f = fixture([alpha(...routes)], { pending: ['alpha'] });
    made.push(f);
    return (await buildModel(f.root)).hashes.get('alpha')?.canonical;
  };
  const read = routeDecl('GET /v1/alpha');
  const mark = ", ferretOnly: 'only a ferret has a reason to call it'";
  const before = await number(read);
  expect(before).toBeString();
  expect(await number(read, routeDecl('GET /v1/alpha/own', mark))).toBe(before as string);
  expect(await number(read, routeDecl('GET /v1/alpha/own', `${mark}, noStore: true`))).toBe(before as string);
  expect(await number(read, routeDecl('GET /v1/alpha/own'))).not.toBe(before as string);
  expect(await number(routeDecl('GET /v1/alpha', ', noStore: true'))).not.toBe(before as string);
});

test('no app names the address of a marked route, and no contract a page reads', () => {
  const addresses = MARKED.map(key => key.split(' ')[1] as string);
  const seen: string[] = [];
  let files = 0;
  for (const pattern of ['packages/app/{src,index.html}/**', 'packages/{core,plugins}/*/{app,contract}/**/*.{ts,tsx}'])
    for (const path of new Bun.Glob(pattern).scanSync({ cwd: ROOT, onlyFiles: true })) {
      if (path.includes('node_modules')) continue;
      files += 1;
      const text = readFileSync(join(ROOT, path), 'utf8');
      if (addresses.some(address => text.includes(address))) seen.push(path);
    }
  expect(files).toBeGreaterThan(1000);
  expect(seen).toEqual([]);
});
