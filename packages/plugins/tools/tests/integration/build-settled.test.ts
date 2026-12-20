import { afterEach, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { lifecycleFixture, links, PIN, until } from './build-lifecycle-support.ts';
const fixtures: Awaited<ReturnType<typeof lifecycleFixture>>[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.dispose();
});
for (const bundle of [true, false])
  test(`an abandoned ${bundle ? 'bundle' : 'standalone'} update releases its root and record after settling, without another config change`, async () => {
    const w = await lifecycleFixture();
    fixtures.push(w);
    const receipt = await w.install(bundle);
    const offered = await w.call('GET', '/v1/tools/update-offer', undefined, [
      ['tool', 'aws'],
      ['project', 'ferretry'],
    ]);
    expect(offered.status, JSON.stringify(offered.json)).toBe(200);
    const update = await w.call('POST', '/v1/tools/update', {
      tool: 'aws',
      project: 'ferretry',
      approve: offered.json,
    });
    expect(update.status, JSON.stringify(update.json)).toBe(200);
    await until(async () => w.started());
    const undone = await w.call('POST', '/v1/tools/undo', { tool: 'aws', project: 'ferretry' });
    expect(undone.status, JSON.stringify(undone.json)).toBe(200);
    if (bundle) {
      const removed = await w.use(async provider => await (await provider.prepareRemove(receipt!)).apply());
      expect(removed.status, JSON.stringify(removed.json)).toBe(200);
    } else {
      const removed = await w.call('DELETE', '/v1/tools/installs/aws/work', undefined, [['project', 'ferretry']]);
      expect(removed.status, JSON.stringify(removed.json)).toBe(200);
    }
    await until(async () => !(await w.records()).builds.some(item => !item.ref.includes(PIN)));
    const before = await readFile(w.projectPath, 'utf8').catch(() => undefined);
    w.release();
    await until(async () => (await w.records()).builds.length === 0 && (await links(w.home)).length === 0);
    expect(await readFile(w.projectPath, 'utf8').catch(() => undefined)).toBe(before);
    expect((await w.records()).builds).toEqual([]);
  });
