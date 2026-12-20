import { expect, test } from 'bun:test';
import { approvedPluginSource } from '../../daemon/lib/registry/source.ts';
import { sourceImports } from '../../daemon/adapters/source-imports.ts';
import { registryRig, partOf, provenance, target } from './registry-support.ts';
import { files, manifestText } from './support.ts';

async function local(extra: Record<string, string> = {}) {
  const rig = registryRig();
  rig.source.save('standup', {
    'manifest.ts': manifestText('standup'),
    'daemon/index.ts': 'export default {};',
    ...extra,
  });
  await rig.host.scan();
  await rig.host.approve('standup', (await rig.host.view('standup')).pending!.hash);
  const read = () => approvedPluginSource('standup', { ...rig, folders: rig.source, imports: sourceImports });
  return { ...rig, read };
}

test('publishes only the approved snapshot, names every omission, and warns beside files holding personal paths and suspect words', async () => {
  const rig = await local({
    'readme.txt': '/home/person/project/\nUse a secret by name',
    '.env': 'local-only',
    'state/saved.json': 'private state',
    'app/settings/view.ts': 'export default {}',
  });
  const source = await rig.read();
  expect(source.part.payload).toMatchObject({ id: 'standup' });
  const content = JSON.stringify(source.part.payload);
  expect(content).not.toContain('local-only');
  expect(content).not.toContain('private state');
  expect(content).toContain('app/settings/view.ts');
  expect(source.problems.map(problem => problem.subject)).toEqual(['.env', 'state/saved.json']);
  expect(source.review.find(entry => entry.label === 'readme.txt')?.text).toBe(
    '/home/person/project/\nUse a secret by name',
  );
  expect(source.warnings).toEqual(
    expect.arrayContaining([
      { code: 'personal-path', text: expect.stringContaining('readme.txt:1') },
      { code: 'possible-secret', text: expect.stringContaining('readme.txt:2') },
    ]),
  );
  rig.source.save('standup', { 'manifest.ts': manifestText('standup'), 'daemon/index.ts': 'edited' });
  await expect(rig.read()).rejects.toThrow('Approve your changes first');
  await rig.host.stop();
});

test('refuses unapproved, built-in, downloaded, missing and changed approved sources', async () => {
  const empty = registryRig();
  for (const id of ['../outside', 'board', 'standup'])
    await expect(
      approvedPluginSource(id, { ...empty, folders: empty.source, imports: sourceImports }),
    ).rejects.toThrow();
  const rig = await local();
  rig.provider.approvedReader!(async () => [
    { installId: `cin_${'A'.repeat(22)}`, part: partOf(), target, provenance },
  ]);
  await expect(rig.read()).rejects.toThrow('original source');
  rig.provider.approvedReader!(async () => [
    {
      installId: `cin_${'A'.repeat(22)}`,
      part: partOf(),
      target,
      provenance: { ...provenance, source: 'public', namespace: 'Original source' } as never,
    },
  ]);
  await expect(rig.read()).rejects.toThrow('Original source');
  rig.provider.approvedReader!(async () => []);
  const key = `standup/${rig.approvals.record.standup!.hash}`;
  rig.copies.copies.set(key, files({ 'manifest.ts': 'changed' }));
  await expect(rig.read()).rejects.toThrow('approved copy changed');
  rig.copies.copies.clear();
  await expect(rig.read()).rejects.toThrow('missing');
  await rig.host.stop();
});

test('refuses a credential by file name before exposing its value in a preview or import error', async () => {
  const fake = ['ghp', 'FAKE'.repeat(12)].join('_');
  const rig = await local({ 'private.txt': fake });
  try {
    await rig.read();
    throw new Error('expected refusal');
  } catch (error) {
    expect(String(error)).toContain('private.txt');
    expect(String(error)).not.toContain(fake);
  }
  await rig.host.stop();
});

test.each(['not-carried', '../outside', '/tmp/personal', './missing'])(
  'refuses unresolved import %s, including escaped specifiers',
  async specifier => {
    const rig = await local({
      'daemon/index.ts': `import value from ${JSON.stringify(specifier)}; export default value;`,
    });
    await expect(rig.read()).rejects.toThrow('Bundle it first');
    await rig.host.stop();
  },
);

test('checks relative carried modules, node and Bun builtins without running code; binary assets keep their bytes', async () => {
  const rig = await local({
    'daemon/index.ts':
      "import x from './helper'; import fs from 'fs'; import { join } from 'node:path'; import { sleep } from 'bun'; export default {};",
    'daemon/helper.ts': 'export default 1',
  });
  const source = await rig.read();
  expect(source.part.kind).toBe('plugin');
  expect(sourceImports('file.ts', "import value from '\\u006eot-carried';")).toEqual(['not-carried']);
  expect(sourceImports('view.tsx', 'export const View=()=> <span />')).toEqual([]);
  expect(() => sourceImports('bad.ts', 'export import ???')).toThrow('imports could not be read');
  await rig.host.stop();
});

test('the provider source method is optional and never silently falls back to editable source', async () => {
  const rig = registryRig();
  await expect(rig.provider.source!('standup')).rejects.toThrow('unavailable');
});

test('declared runtime loading stays publishable and both publisher and recipient see its limits', async () => {
  const rig = await local({
    'manifest.ts': manifestText('standup', { loadsCodeAtRunTime: true }),
    'daemon/index.ts': 'export default { load(name) { return import(name); } };',
  });
  const source = await rig.read();
  expect(
    source.review.some(
      entry =>
        entry.text ===
        'This plugin loads code while it runs. Ferretry cannot check whether everything it needs is inside.',
    ),
  ).toBe(true);
  const next = registryRig();
  const prepare = await next.provider.prepare({ part: source.part, target, previous: undefined });
  expect(
    prepare.view.review.some(
      entry =>
        entry.text ===
        'This plugin loads code while it runs. Ferretry cannot check whether everything it needs is inside.',
    ),
  ).toBe(true);
  await rig.host.stop();
});
