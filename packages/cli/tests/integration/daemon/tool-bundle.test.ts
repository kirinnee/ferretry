/** The shipped CLI and daemon registry: portable tool source → owner signing → verified file install. Nix alone is stood in. */
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson } from '@ferretry/std';
import { bootRealDaemon, type RealDaemon } from '../support/real-daemon.ts';

test('pack, owner review, signed export, import and install use the public commands', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'fy-tool-publish-'));
  let daemon: RealDaemon | undefined;
  try {
    const bin = join(folder, 'bin');
    const built = join(folder, 'built');
    await mkdir(bin, { recursive: true });
    await mkdir(join(built, 'bin'), { recursive: true });
    // A build counts only when it holds the tool's own program.
    for (const name of ['cloud-one', 'cloud-two'])
      await writeFile(join(built, 'bin', name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
    await writeFile(
      join(bin, 'nix'),
      `#!/bin/sh
case "$1" in
  build)
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --out-link ]; then shift; ln -sfn ${quote(built)} "$1"; fi
      shift
    done
    printf '%s\\n' ${quote(built)}
    ;;
  *) printf '%s\\n' 'tool fixture refuses unexpected nix use' >&2; exit 1 ;;
esac
`,
      { mode: 0o755 },
    );
    const preload = join(folder, 'nix-path.ts');
    await writeFile(preload, `process.env.PATH = ${JSON.stringify(bin)} + ':' + process.env.PATH;\n`);
    daemon = await bootRealDaemon([{ id: 'packer', mode: 'auto' }], {}, { preload });
    const projectIds: string[] = [];
    for (const name of ['publisher', 'recipient']) {
      const path = join(folder, name);
      await mkdir(path);
      const made = await daemon.call('POST', '/v1/projects', { kind: 'existing-folder', path });
      expect(made.status, made.text).toBe(200);
      projectIds.push((JSON.parse(made.text) as { id: string }).id);
    }
    const members: { manifest: Record<string, unknown>; skill: { path: string; content: string }[]; as: string }[] = [];
    for (const name of ['cloud-one', 'cloud-two']) {
      const packagePath = join(folder, name);
      await mkdir(join(packagePath, 'skill'), { recursive: true });
      await writeFile(
        join(packagePath, 'tool.yaml'),
        Bun.YAML.stringify({
          name,
          title: name,
          describe: 'Cloud fixture',
          flake: { ref: `github:example/${name}/${'a'.repeat(40)}`, lock: `sha256-${'A'.repeat(43)}=` },
          skill: 'skill',
          setup: { kind: 'none' },
          secrets: [{ name: 'AWS_PROFILE', describe: 'An optional profile', required: false }],
          expiry: 'never',
          selfMaintaining: false,
        }),
      );
      await writeFile(
        join(packagePath, 'skill', 'SKILL.md'),
        `# ${name}\nUse the cloud command. Save it to /tmp/out.json; use /help.\n`,
      );
      const added = await daemon.fy('owner', [
        'tool',
        'add',
        packagePath,
        '--project',
        projectIds[0]!,
        '--as',
        'mine',
        '--secret',
        'AWS_PROFILE=PERSON_PROFILE',
        '--json',
      ]);
      expect(added.code, added.err).toBe(0);
      const files = await daemon.fy('owner', ['tool', 'show', name, '--files', '--project', projectIds[0]!]);
      expect(files.code, files.err).toBe(0);
      expect(files.out).not.toContain('PERSON_PROFILE');
      members.push({ ...JSON.parse(files.out), as: 'work' });
    }
    const payload = { tools: members };
    const encoded = canonicalJson(payload);
    if (!encoded.ok) throw new Error('fixture payload must be canonical');
    const source = {
      kind: 'tool',
      name: 'cloud-tools',
      package: {
        source: {
          type: 'public',
          url: 'https://example.invalid/tools',
          namespace: 'example/tools',
          revision: '1',
          signedByPerson: false,
        },
        pin: {
          digest: `sha256:${createHash('sha256').update(encoded.text).digest('hex')}`,
          size: Buffer.byteLength(encoded.text),
          publishedAt: '2026-10-31T09:00:00.000Z',
        },
        license: 'MIT',
        parts: [{ id: 'tools', kind: 'tool', name: 'Cloud tools', payload }],
      },
    };
    const sourcePath = join(folder, 'source.json');
    await writeFile(sourcePath, JSON.stringify(source));
    const made = await daemon.fy('owner', ['registry', 'create', 'Cloud', '--json']);
    expect(made.code, made.err).toBe(0);
    const registryId = (made.json as { id: string }).id;
    const refused = await daemon.fy('packer', [
      'registry',
      'add',
      registryId,
      '--tool',
      sourcePath,
      '--summary',
      'Cloud tools together',
      '--yes',
      '--json',
    ]);
    expect(refused.code).not.toBe(0);
    const added = await daemon.fy('owner', [
      'registry',
      'add',
      registryId,
      '--tool',
      sourcePath,
      '--summary',
      'Cloud tools together',
      '--yes',
      '--json',
    ]);
    expect(added.code, added.err).toBe(0);
    // The same tool-source name reviews and publishes a new version without keeping its bytes in listings.
    const first = added.json as { itemId: string };
    source.package.source.revision = '2';
    await writeFile(sourcePath, JSON.stringify(source));
    const updated = await daemon.fy('owner', [
      'registry',
      'add',
      registryId,
      '--tool',
      sourcePath,
      '--summary',
      'Cloud tools together',
      '--yes',
      '--json',
    ]);
    expect(updated.code, updated.err).toBe(0);
    expect(updated.json).toMatchObject({ itemId: first.itemId, itemVersion: 2 });
    const repeated = await daemon.fy('owner', [
      'registry',
      'add',
      registryId,
      '--tool',
      sourcePath,
      '--summary',
      'Cloud tools together',
      '--yes',
      '--json',
    ]);
    expect(repeated.code, repeated.err).toBe(0);
    expect(repeated.json).toMatchObject({ outcome: 'unchanged', itemId: first.itemId, itemVersion: 2 });
    const exportPath = join(folder, 'cloud.registry.json');
    const noAgentSign = await daemon.fy('packer', [
      'registry',
      'export',
      registryId,
      '--out',
      exportPath,
      '--yes',
      '--json',
    ]);
    expect(noAgentSign.code).not.toBe(0);
    const exported = await daemon.fy('owner', [
      'registry',
      'export',
      registryId,
      '--out',
      exportPath,
      '--yes',
      '--json',
    ]);
    expect(exported.code, exported.err).toBe(0);
    const reviews = exported.err.split('\n').flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
    const preview = reviews.find(review => review.phase === 'preview')?.preview;
    expect(preview).toBeDefined();
    const contents = JSON.parse(
      preview.review.find((entry: { label: string }) => entry.label.startsWith('Part tools:')).text,
    );
    expect(contents).toEqual(payload);
    const text = await readFile(exportPath, 'utf8');
    expect(text).not.toContain('PERSON_PROFILE');
    expect(text).not.toContain(folder);
    const signed = JSON.parse(text);
    expect(signed.signedManifest.sig.length).toBeGreaterThan(50);
    let installed: Awaited<ReturnType<RealDaemon['fy']>> | undefined;
    for (let attempt = 0; attempt < 10; attempt++) {
      installed = await daemon.fy('owner', [
        'registry',
        'install',
        exportPath,
        '--project',
        join(folder, 'recipient'),
        '--harness',
        'claude',
        '--unbound',
        'AWS_PROFILE',
        '--yes',
        '--json',
      ]);
      if (installed.code === 0 || !installed.err.includes('building')) break;
      await Bun.sleep(100);
    }
    expect(installed?.code, installed?.err).toBe(0);
    const file = Bun.YAML.parse(
      await readFile(join(daemon.home, 'config', 'tool-installs', `${projectIds[1]}.yaml`), 'utf8'),
    ) as {
      tools: Record<string, { installs: { work: { secrets: Record<string, string>; registry: { itemId: string } } } }>;
    };
    for (const name of ['cloud-one', 'cloud-two']) {
      expect(file.tools[name]!.installs.work.registry.itemId).toBe(signed.items[0].itemId);
      expect(file.tools[name]!.installs.work.secrets).toEqual({});
    }
    const publisher = await readFile(join(daemon.home, 'config', 'tool-installs', `${projectIds[0]}.yaml`), 'utf8');
    expect(publisher).toContain('PERSON_PROFILE');
  } finally {
    await daemon?.dispose();
    await rm(folder, { recursive: true, force: true });
  }
});
