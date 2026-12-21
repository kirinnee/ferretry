import { describe, expect, test } from 'bun:test';
import { checkedPluginPackage, pluginPackageReview, privatePluginPath } from '../../daemon/lib/registry/package.ts';
import { checks, packageOf } from './registry-support.ts';

const textFile = (path: string, content = '') => ({
  path,
  content,
  encoding: 'text' as const,
  size: new TextEncoder().encode(content).length,
});

describe('the install and publication parser', () => {
  test('credential-shaped file names refuse before being repeated by a parser error', async () => {
    const value = ['ghp', 'FAKE'.repeat(12)].join('_');
    const pkg = packageOf();
    pkg.files.push(textFile(`${value}.txt`, 'ordinary text'));
    let message = '';
    try {
      await checkedPluginPackage(pkg, checks);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('credential shape');
    expect(message).not.toContain(value);
  });
  test('the recipient parser refuses a credential shape without exposing its value', async () => {
    const pkg = packageOf();
    const value = ['ghp', 'FAKE'.repeat(12)].join('_');
    pkg.files.push(textFile('readme.txt', value));
    try {
      await checkedPluginPackage(pkg, checks);
      throw new Error('expected refusal');
    } catch (error) {
      expect(String(error)).toContain('readme.txt: a known credential shape');
      expect(String(error)).not.toContain(value);
    }
  });
  test('keeps every text byte, including non-ASCII content, and reviews the full files', async () => {
    const pkg = packageOf();
    pkg.files.push(textFile('readme.txt', 'hello 🌱\nsecond line'));
    const result = await checkedPluginPackage(pkg, checks);
    expect(result.manifest.id).toBe('standup');
    expect(result.hash).toHaveLength(64);
    const review = await pluginPackageReview(pkg, result.files, checks.sha256);
    expect(review.find(entry => entry.label === 'readme.txt')?.text).toBe('hello 🌱\nsecond line');
    expect(review[0]?.text).toContain('rights');
  });
  test('carries accepted binary assets with their size and digest; never labels binary code as a document', async () => {
    const pkg = packageOf();
    pkg.files.push({ path: 'icon.png', content: '/wAB', encoding: 'base64', size: 3 });
    const result = await checkedPluginPackage(pkg, checks);
    expect([...result.files.get('icon.png')!]).toEqual([255, 0, 1]);
    const review = await pluginPackageReview(pkg, result.files, checks.sha256);
    expect(review.at(-1)).toMatchObject({
      label: 'icon.png',
      document: false,
      text: expect.stringContaining('3 bytes · SHA-256'),
    });
  });
  test.each([
    '../secret.ts',
    '/tmp/a.ts',
    'x/../a.ts',
    'x\\a.ts',
    'x//a.ts',
    '-a.ts',
    'NUL.txt',
    'a.',
    'a/é.ts',
    'a/'.repeat(17) + 'x.ts',
    'a'.repeat(256),
  ])('refuses unsafe or ambiguous path %s', async path => {
    const pkg = packageOf();
    pkg.files.push(textFile(path));
    await expect(checkedPluginPackage(pkg, checks)).rejects.toThrow('portable');
  });
  test.each([
    'settings/local.yaml',
    'state/save.json',
    'node_modules/a.js',
    '.env',
    'a/.git/config',
    'secrets.txt/.key',
    'config/key.txt',
    'plugin.yaml',
  ])('never includes private path %s', async path => {
    expect(privatePluginPath(path)).toBe(true);
    const pkg = packageOf();
    pkg.files.push(textFile(path));
    await expect(checkedPluginPackage(pkg, checks)).rejects.toThrow();
  });
  test('refuses aliases and file/folder overlap before a write', async () => {
    for (const extra of [[textFile('MANIFEST.ts')], [textFile('daemon')]]) {
      const pkg = packageOf();
      pkg.files.push(...extra);
      await expect(checkedPluginPackage(pkg, checks)).rejects.toThrow(
        extra[0]?.path === 'daemon' ? 'also used as a folder' : 'occurs twice',
      );
    }
  });
  test.each([
    { path: 'bad.png', encoding: 'base64', content: 'bad!', size: 3 },
    { path: 'bad.png', encoding: 'base64', content: '/w', size: 1 },
    { path: 'bad.png', encoding: 'base64', content: 'aGk=', size: 2 },
    { path: 'bad.ts', encoding: 'base64', content: '/w==', size: 1 },
    { path: 'bad.txt', encoding: 'text', content: 'longer', size: 1 },
  ])('refuses an unreadable or incorrectly encoded file %#', async file => {
    const pkg = packageOf();
    pkg.files.push(file as never);
    await expect(checkedPluginPackage(pkg, checks)).rejects.toThrow();
  });
  test('refuses missing, malformed, executable and impersonating manifests, and missing entry points', async () => {
    const pkg = packageOf();
    for (const files of [
      pkg.files.filter(file => file.path !== 'manifest.ts'),
      [textFile('manifest.ts', 'throw Error("do not run")'), textFile('daemon/index.ts')],
      [textFile('manifest.ts', pkg.files[0]!.content)],
    ]) {
      await expect(checkedPluginPackage({ ...pkg, files }, checks)).rejects.toThrow();
    }
    for (const id of ['board', 'plugins'])
      await expect(checkedPluginPackage(packageOf('1.0.0', id), checks)).rejects.toThrow();
    await expect(
      checkedPluginPackage(
        { ...pkg, files: [...pkg.files, ...Array.from({ length: 200 }, (_, i) => textFile(`f${i}.txt`))] },
        checks,
      ),
    ).rejects.toThrow('invalid');
    await expect(checkedPluginPackage({ ...pkg, unknown: true }, checks)).rejects.toThrow('invalid');
  });
  test('refuses the shared total-byte limit even for accepted binary asset types', async () => {
    const pkg = packageOf();
    const content = btoa(String.fromCharCode(255).repeat(1024 * 1024));
    for (let i = 0; i < 9; i++)
      pkg.files.push({ path: `image${i}.png`, content, encoding: 'base64', size: 1024 * 1024 });
    await expect(checkedPluginPackage(pkg, checks)).rejects.toThrow('larger than 8 MiB');
  });
});

test('code under app/settings and daemon/config is ordinary carried source; only top-level private folders are excluded', async () => {
  const pkg = packageOf();
  pkg.files.push(
    textFile('app/settings/view.ts', 'export default {}'),
    textFile('daemon/config/read.ts', 'export default {}'),
  );
  const checked = await checkedPluginPackage(pkg, checks);
  expect(checked.files.has('app/settings/view.ts')).toBe(true);
  expect(checked.files.has('daemon/config/read.ts')).toBe(true);
});
