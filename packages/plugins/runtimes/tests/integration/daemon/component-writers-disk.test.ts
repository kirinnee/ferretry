/**
 * The setup import's door to each owner's write, with an owner that writes REAL files into a temp folder and the real
 * `withinMs` bound on a real timer: what lands on disk is what the owner was handed, a slow owner is a refusal in a
 * sentence (never a hang), and one owner's trouble never throws out of the door.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import type { ComponentPutResult, ProfileComponentSource } from '../../../contract/index.ts';
import { componentWriters } from '../../../daemon/adapters/component-writers.ts';
import { withinMs } from '../../../daemon/adapters/profile-components.ts';

const WRITE = {
  kind: 'mcp',
  name: 'github',
  reference: 'mcp/github',
  file: 'mcp/github.yaml',
  text: 'a: 1\n',
} as const;
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const real = withinMs((delay, fn) => {
  const timer = setTimeout(fn, delay);
  return () => clearTimeout(timer);
}, 5_000);

/** An owner whose `put` writes the document to a real folder and answers `answer`. */
async function diskOwner(answer: ComponentPutResult | Error | 'slow') {
  const root = await realpath(await mkdtemp(`${tmpdir()}/fy-owner-`));
  roots.push(root);
  const source: ProfileComponentSource = {
    list: async () => [],
    read: async () => undefined,
    put: async (name, text) => {
      await writeFile(join(root, `${name}.yaml`), text);
      if (answer instanceof Error) throw answer;
      if (answer === 'slow') return await new Promise<ComponentPutResult>(() => undefined);
      return answer;
    },
  };
  return { root, source };
}

describe('componentWriters over an owner that writes real files', () => {
  it('should write the document the owner was handed, and carry back warnings, created names and etags', async () => {
    // Arrange
    const owner = await diskOwner({
      ok: true,
      warnings: ['command "x" is not on this machine'],
      created: ['github'],
      etags: { github: 'etag-1' },
    });
    const writers = componentWriters(() => owner.source, real);

    // Act
    const outcome = await writers.put(WRITE);

    // Assert
    should(outcome).eql({
      outcome: 'written',
      warnings: ['command "x" is not on this machine'],
      created: ['github'],
      etags: { github: 'etag-1' },
    });
    should(await readFile(join(owner.root, 'github.yaml'), 'utf8')).equal('a: 1\n');
  });

  it('should leave out empty warnings, created names and etags, and say held when the owner holds the change', async () => {
    // Arrange
    const owner = await diskOwner({ ok: true, held: true, warnings: [], created: [], etags: {} });
    const writers = componentWriters(() => owner.source, real);

    // Act / Assert
    should(await writers.put(WRITE)).eql({ outcome: 'held' });
  });

  it('should hand a replace the owned names and the etags the import left', async () => {
    // Arrange
    const seen: unknown[] = [];
    const source: ProfileComponentSource = {
      list: async () => [],
      read: async () => undefined,
      put: async (_name, _text, _files, options) => {
        seen.push(options);
        return { ok: true };
      },
    };
    const writers = componentWriters(() => source, real);

    // Act
    await writers.put({ ...WRITE, replace: true });
    await writers.put({ ...WRITE, replace: true, owned: ['github'], etags: { github: 'etag-0' } });

    // Assert
    should(seen).eql([
      { replace: true, owned: [], etags: {} },
      { replace: true, owned: ['github'], etags: { github: 'etag-0' } },
    ]);
  });

  it("should carry the owner's refusal, and say in a sentence when it throws with or without a message", async () => {
    // Arrange
    const refusing = await diskOwner({ ok: false, reason: 'a raw secret is not allowed in "env"' });
    const throws = await diskOwner(new Error('disk full'));
    const silent = await diskOwner(new Error(''));

    // Act / Assert
    should(await componentWriters(() => refusing.source, real).put(WRITE)).eql({
      outcome: 'refused',
      reason: 'a raw secret is not allowed in "env"',
    });
    should(await componentWriters(() => throws.source, real).put(WRITE)).eql({
      outcome: 'refused',
      reason: 'disk full',
    });
    should(await componentWriters(() => silent.source, real).put(WRITE)).eql({
      outcome: 'refused',
      reason: 'it could not be written',
    });
  });

  it('should refuse in a sentence, never hang, when the owner does not answer in time', async () => {
    // Arrange
    const slow = await diskOwner('slow');
    const quick = withinMs((delay, fn) => {
      const timer = setTimeout(fn, delay);
      return () => clearTimeout(timer);
    }, 50);

    // Act
    const outcome = await componentWriters(() => slow.source, quick).put(WRITE);

    // Assert
    should(outcome).eql({
      outcome: 'refused',
      reason: 'the part of Ferretry that owns them did not answer in time',
    });
  });

  it('should refuse in a sentence when no part owns the kind, the owner is off, or it offers no write', async () => {
    // Arrange
    const off = componentWriters(() => 'unavailable', real);
    const none = componentWriters(() => ({ list: async () => [], read: async () => undefined }), real);
    const unowned = componentWriters(() => 'unavailable', real);

    // Act / Assert
    should(await off.put(WRITE)).eql({
      outcome: 'refused',
      reason: 'the part of Ferretry that owns them is not running',
    });
    should(await none.put(WRITE)).eql({
      outcome: 'refused',
      reason: 'the part of Ferretry that owns them cannot take an import yet',
    });
    should(
      await unowned.put({ kind: 'settings', name: 's', reference: 'settings/s', file: 'settings/s.yaml', text: '' }),
    ).eql({ outcome: 'refused', reason: 'no part of Ferretry owns these components' });
  });
});

describe('the folder of an installed skill, asked of the owner of skills', () => {
  const FOLDER = { files: [{ path: 'SKILL.md', content: 'Tidy.' }], skipped: [] };
  const skills = (folder?: ProfileComponentSource['folder']): ProfileComponentSource => ({
    list: async () => [],
    read: async () => undefined,
    ...(folder === undefined ? {} : { folder }),
  });

  it('should hand on what the owner gives, and nothing when the owner is off or has no folders', async () => {
    should(await componentWriters(() => skills(async () => FOLDER), real).skillFolder?.('tidy')).eql(FOLDER);
    should(await componentWriters(() => skills(), real).skillFolder?.('tidy')).be.undefined();
    should(await componentWriters(() => 'unavailable', real).skillFolder?.('tidy')).be.undefined();
  });

  it('should say so when the owner does not answer in time', async () => {
    const soon = withinMs((_delay, fn) => {
      const timer = setTimeout(fn, 5);
      return () => clearTimeout(timer);
    }, 5_000);
    const never = skills(async () => await new Promise<undefined>(() => undefined));

    should(await componentWriters(() => never, soon).skillFolder?.('tidy')).eql({
      files: [],
      skipped: [{ path: '', reason: 'Skills did not hand it over in time' }],
    });
  });
});
