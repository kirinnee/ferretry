import { afterEach, describe, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { fsAppStore } from '../../../agent/mcp/adapters/app-store.ts';

const homes: string[] = [];
const home = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fyh-f-store-'));
  homes.push(dir);
  return dir;
};
afterEach(async () => {
  for (const dir of homes.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('fsAppStore', () => {
  it('stores bytes under their SHA-256, privately, leaving no temporary file, and is idempotent', async () => {
    const dir = await home();
    const store = fsAppStore(dir);
    const bytes = new TextEncoder().encode('<html>hi</html>');
    const expected = createHash('sha256').update(bytes).digest('hex');
    const first = await store.put(bytes);
    const second = await store.put(bytes);
    should(first).eql({ sha256: expected, bytes: bytes.byteLength });
    should(second).eql(first);
    should(await readFile(join(dir, 'apps', `${expected}.html`))).eql(Buffer.from(bytes));
    should((await stat(join(dir, 'apps', `${expected}.html`))).mode & 0o777).equal(0o600);
    should((await stat(join(dir, 'apps'))).mode & 0o777).equal(0o700);
    should(await readdir(join(dir, 'apps'))).eql([`${expected}.html`]);
    should(await store.has(expected)).be.true();
    should(await store.has('0'.repeat(64))).be.false();
  });
  it('refuses to look up anything that is not a lowercase sha-256 (no path can be built from it)', async () => {
    const store = fsAppStore(await home());
    for (const bad of ['../x', 'a'.repeat(63), 'A'.repeat(64), '']) {
      should(await store.has(bad)).be.false();
      should(await store.origins(bad)).eql([]);
    }
  });
  it('records each origin once, keeps simultaneous additions, and reads an unreadable record as none', async () => {
    const dir = await home();
    const store = fsAppStore(dir);
    const { sha256 } = await store.put(new TextEncoder().encode('x'));
    const a = { server: 'a', tool: 't', resourceUri: 'ui://a/x' };
    const b = { server: 'b', tool: 't', resourceUri: 'ui://b/x' };
    await Promise.all([store.addOrigin(sha256, a), store.addOrigin(sha256, b), store.addOrigin(sha256, a)]);
    should([...(await store.origins(sha256))].sort((x, y) => x.server.localeCompare(y.server))).eql([a, b]);
    await Bun.write(join(dir, 'apps', `${sha256}.json`), '{"origins":[{"server":1}]}');
    should(await store.origins(sha256)).eql([]);
    await Bun.write(join(dir, 'apps', `${sha256}.json`), 'not json');
    should(await store.origins(sha256)).eql([]);
  });
});
