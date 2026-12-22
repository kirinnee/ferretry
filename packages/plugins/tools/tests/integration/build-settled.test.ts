import { afterEach, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { lifecycleFixture, links, PIN, until } from './build-lifecycle-support.ts';
import { approval, part, target } from '../unit/bundle-support.ts';
import { installApproval } from '../../daemon/lib/need-install.ts';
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
    await until(async () => w.newerKept());
    // The root goes after the build was recorded, so the records are read second.
    await until(async () => (await links(w.home)).length === 0 && (await w.records()).builds.length === 0);
    expect(await readFile(w.projectPath, 'utf8').catch(() => undefined)).toBe(before);
    expect((await w.records()).builds).toEqual([]);
  });

test('a changed bundle skill launches through the real kernel shared-tree rule from its isolated archive', async () => {
  const w = await lifecycleFixture();
  fixtures.push(w);
  const previous = await w.install(true);
  const skill = [{ path: 'SKILL.md', content: '# New AWS skill\n' }];
  const next = part({ tools: [{ manifest: w.pkg, skill, as: 'work' }] });
  const applied = await w.use(
    async provider =>
      await (await provider.prepare({ part: next, target, previous: previous! })).apply({
        ...approval,
        provenance: { ...approval.provenance, version: 2, digest: `sha256:${'1'.repeat(64)}` },
      }),
  );
  expect(applied.status, JSON.stringify(applied.json)).toBe(200);
  const parts = await w.parts();
  expect(parts.some(item => item.kind === 'skill' && item.name === 'aws')).toBe(true);
  const hash = installApproval(w.pkg, skill).packageHash;
  expect(JSON.stringify(parts)).toContain(hash);
  expect(await readFile(join(w.home, 'state/tools/skills/_revisions/aws', hash, 'SKILL.md'), 'utf8')).toBe(
    skill[0]!.content,
  );
});
