import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/index.ts';
import { type AnyConfigDef, ConfigPathClaimError } from '../../../host/config/claims.ts';
import { schemaFileName } from '../../../host/config/schemas.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { configHarness, HOME, loginsDef, manualClock, captureLog, testEtag, updatesDef } from './support.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';

const limitOf = (h: ReturnType<typeof configHarness>) =>
  (h.files.port('updates').file(updatesDef) as { limit: number } | undefined)?.limit;

describe('config files: last good', () => {
  test('a file that does not parse keeps its last good version in effect, and the issue is located', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    expect(limitOf(h)).toBe(5);
    h.fs.seed(h.path('updates.yaml'), 'limit: 5\n  bad: [unclosed\n');
    await h.files.reload();
    expect(limitOf(h)).toBe(5);
    const issue = h.files.status().issues.find(i => i.path === 'updates.yaml');
    expect(issue?.severity).toBe('error');
    expect(issue?.line).toBeGreaterThan(0);
    expect(h.files.status().files).toContainEqual({ path: 'updates.yaml', plugin: 'updates', state: 'invalid' });
  });

  test('a file that breaks its schema keeps the last good version; fixing it puts the fix into effect', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    h.fs.seed(h.path('updates.yaml'), 'limit: many\n');
    await h.files.reload();
    expect(limitOf(h)).toBe(5);
    expect(h.files.status().issues[0]?.message).toContain('limit');
    h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
    await h.files.reload();
    expect(limitOf(h)).toBe(4);
    expect(h.files.status().issues).toEqual([]);
  });

  test('the last good version survives a restart: the accepted record is in state/kernel/accepted-config/', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    expect([...h.fs.snapshot().keys()].some(p => p.startsWith(`${HOME}/state/kernel/accepted-config/`))).toBe(true);
    h.fs.seed(h.path('updates.yaml'), '{ broken');
    const again = h.restart();
    await again.reload();
    expect((again.port('updates').file(updatesDef) as { limit: number }).limit).toBe(5);
  });

  test('a file that is a link or too large is not read, and its last good version stays', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    h.fs.seed(h.path('updates.yaml'), `limit: 3\n# ${'x'.repeat(300 * 1024)}\n`);
    await h.files.reload();
    expect(limitOf(h)).toBe(5);
    expect(h.files.status().issues[0]?.message).toContain('not read');
  });

  test('a file nobody has accepted yet and that is broken is not in effect at all', async () => {
    const h = configHarness();
    h.fs.seed(h.path('updates.yaml'), 'limit: [');
    await h.files.reload();
    expect(limitOf(h)).toBeUndefined();
  });
});

describe('config files: held loosening', () => {
  test('a write that loosens is written and held, the tighter version stays in effect, and confirming it applies it', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const result = await h.files.write('updates', updatesDef, undefined, 'limit: 50\n');
    expect(result.kind).toBe('held');
    if (result.kind !== 'held') return;
    expect(result.sentences).toEqual(['raises the limit from 5 to 50']);
    expect(limitOf(h)).toBe(5);
    expect(h.fs.snapshot().get(h.path('updates.yaml'))).toBe('limit: 50\n');
    expect(h.files.held()).toMatchObject([{ id: result.id, plugin: 'updates', path: 'updates.yaml', removal: false }]);
    expect(await h.files.confirm(result.id)).toBe(true);
    expect(limitOf(h)).toBe(50);
    expect(h.files.held()).toEqual([]);
  });

  test('a confirmed loosening is not asked about again after a restart', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const held = await h.files.write('updates', updatesDef, undefined, 'limit: 50\n');
    if (held.kind === 'held') await h.files.confirm(held.id);
    const again = h.restart();
    await again.reload();
    expect((again.port('updates').file(updatesDef) as { limit: number }).limit).toBe(50);
    expect(again.held()).toEqual([]);
  });

  test('a write the caller may confirm in the same act is applied, and says what it loosened', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const result = await h.files.write('updates', updatesDef, undefined, 'limit: 50\n', { confirmedLoosening: true });
    expect(result).toMatchObject({ kind: 'applied', loosened: ['raises the limit from 5 to 50'] });
    expect(limitOf(h)).toBe(50);
  });

  test('tightening applies at once and asks nobody', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    expect(await h.files.write('updates', updatesDef, undefined, 'limit: 2\n')).toMatchObject({
      kind: 'applied',
      loosened: [],
    });
    expect(limitOf(h)).toBe(2);
  });

  test('a hand edit on disk that loosens is held on the next reload', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    h.fs.seed(h.path('updates.yaml'), 'limit: 99\n');
    await h.files.reload();
    expect(limitOf(h)).toBe(5);
    expect(h.files.held()).toHaveLength(1);
    expect(h.files.status().files).toContainEqual({ path: 'updates.yaml', plugin: 'updates', state: 'pending' });
  });

  test('a first file is judged against nothing in effect: loosens(undefined, after) decides', async () => {
    const h = configHarness();
    h.fs.seed(h.path('updates.yaml'), 'limit: 99\n');
    await h.files.reload();
    expect(h.files.held()).toHaveLength(1);
    expect(limitOf(h)).toBeUndefined();
  });

  test('confirm and discard name ONE reviewed edit: a stale id touches nothing', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const held = await h.files.write('updates', updatesDef, undefined, 'limit: 50\n');
    if (held.kind !== 'held') throw new Error('expected held');
    await h.files.write('updates', updatesDef, undefined, 'limit: 60\n');
    expect(await h.files.confirm(held.id)).toBe(false);
    expect(await h.files.discard(held.id)).toBe(false);
    expect(limitOf(h)).toBe(5);
    expect(await h.files.confirm('nothing@000')).toBe(false);
  });

  test('R-0274 confirm and discard compare the FULL etag: a file swapped after the review for one with the same 12-character prefix is touched by neither', async () => {
    // Two texts whose etags under TEST_ETAG_KEY (the harness's key) agree on the first 12 hex characters (a birthday search on 48 bits).
    const reviewed = 'limit: 6\nnote: a8776176\n';
    const unseen = 'limit: 999999\nnote: b2234749\n';
    expect(testEtag(unseen).slice(0, 12)).toBe(testEtag(reviewed).slice(0, 12));
    expect(testEtag(unseen)).not.toBe(testEtag(reviewed));
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    h.fs.seed(h.path('updates.yaml'), reviewed);
    await h.files.reload();
    const id = h.files.held()[0]?.id;
    if (id === undefined) throw new Error('expected a held edit');
    h.fs.seed(h.path('updates.yaml'), unseen);
    expect(await h.files.confirm(id)).toBe(false);
    expect(await h.files.discard(id)).toBe(false);
    expect(limitOf(h)).toBe(5);
    expect(h.fs.snapshot().get(h.path('updates.yaml'))).toBe(unseen);
    expect(h.files.held()).toHaveLength(1);
  });

  test('discarding a held edit puts the version in effect back on disk', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const held = await h.files.write('updates', updatesDef, undefined, 'limit: 50\n');
    if (held.kind !== 'held') throw new Error('expected held');
    expect(await h.files.discard(held.id)).toBe(true);
    expect(h.fs.snapshot().get(h.path('updates.yaml'))).toBe('limit: 5\n');
    expect(limitOf(h)).toBe(5);
    expect(h.files.held()).toEqual([]);
  });

  test('deleting a file is an edit to its defaults, judged the same way', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const removed = await h.files.remove('updates', updatesDef, undefined);
    expect(removed.kind).toBe('held');
    expect(limitOf(h)).toBe(5);
    expect(h.files.held()[0]?.removal).toBe(true);
    const confirmed = h.files.held()[0];
    if (confirmed !== undefined) expect(await h.files.confirm(confirmed.id)).toBe(true);
    expect(limitOf(h)).toBeUndefined();
  });

  test('deleting a file whose defaults are no looser applies at once', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 20\n', { confirmedLoosening: true });
    expect(await h.files.remove('updates', updatesDef, undefined)).toMatchObject({ kind: 'applied' });
    expect(limitOf(h)).toBeUndefined();
  });
});

describe('config files: no raw secret', () => {
  const KEY = `sk-${'a1B2c3D4'.repeat(4)}`;

  test('a write holding a raw secret is refused whole, the file is not written, and the value is never repeated', async () => {
    const h = configHarness();
    const result = await h.files.write('updates', updatesDef, undefined, `limit: 3\napiKey: ${KEY}\n`);
    expect(result.kind).toBe('refused');
    if (result.kind !== 'refused') return;
    expect(result.reason).toBe('raw_secret');
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(h.fs.snapshot().has(h.path('updates.yaml'))).toBe(false);
  });

  test('a token-shaped unknown KEY is refused like a raw-secret value and appears in no answer, sentence or log line', async () => {
    const h = configHarness();
    const NAME = `ghp_${'a1B2c3D4'.repeat(3)}`;
    const result = await h.files.write('updates', updatesDef, undefined, `limit: 3\n${NAME}: true\n`);
    expect(result.kind).toBe('refused');
    if (result.kind !== 'refused') return;
    expect(result.reason).toBe('raw_secret');
    expect(JSON.stringify(result)).not.toContain(NAME);
    expect(JSON.stringify(result)).toContain('a name in here looks like a raw secret');
    expect(h.fs.snapshot().has(h.path('updates.yaml'))).toBe(false);
    // the same key found on disk: the last good version stays, and neither the status nor the log carry the key
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    h.fs.seed(h.path('updates.yaml'), `limit: 1\n${NAME}: true\n`);
    await h.files.reload();
    expect(limitOf(h)).toBe(5);
    expect(h.log.lines.join('\n')).not.toContain(NAME);
    expect(JSON.stringify(h.files.status())).not.toContain(NAME);
    expect(h.files.status().issues[0]?.fix).toContain('fy secret set NAME');
  });

  test('a ${secret:NAME} placeholder is allowed', async () => {
    const h = configHarness();
    const result = await h.files.write('updates', updatesDef, undefined, 'limit: 3\napiKey: ${secret:UPDATES_KEY}\n');
    expect(result.kind).toBe('applied');
  });

  test('a file on disk that holds a raw secret keeps its last good version, and the log never carries the value', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    h.fs.seed(h.path('updates.yaml'), `limit: 1\napiKey: ${KEY}\n`);
    await h.files.reload();
    expect(limitOf(h)).toBe(5);
    expect(h.log.lines.join('\n')).not.toContain(KEY);
    expect(JSON.stringify(h.files.status())).not.toContain(KEY);
    expect(h.files.status().issues[0]?.fix).toContain('fy secret set NAME');
  });
});

describe('config files: comment-keeping writes', () => {
  const COMMENTED =
    '# yaml-language-server: $schema=.schema/updates.json\n# how many we keep\nlimit: 5 # five is plenty\n\n# owner note\nnote: hello\n';

  test('a patch changes only the changed key; comments and order survive', async () => {
    const h = configHarness();
    h.fs.seed(h.path('updates.yaml'), COMMENTED);
    await h.files.reload();
    const result = await h.files.write('updates', updatesDef, undefined, { patch: { note: 'goodbye' } });
    expect(result.kind).toBe('applied');
    const text = h.fs.snapshot().get(h.path('updates.yaml')) ?? '';
    expect(text).toContain('# how many we keep');
    expect(text).toContain('limit: 5 # five is plenty');
    expect(text).toContain('# owner note');
    expect(text).toContain('note: goodbye');
    expect(text).not.toContain('hello');
  });

  test('a patch that sets a key to undefined removes it, and a default is not written in', async () => {
    const h = configHarness();
    h.fs.seed(h.path('updates.yaml'), COMMENTED);
    await h.files.reload();
    await h.files.write('updates', updatesDef, undefined, { patch: { note: undefined } });
    const text = h.fs.snapshot().get(h.path('updates.yaml')) ?? '';
    expect(text).not.toContain('note');
    expect(text).toContain('# how many we keep');
  });

  test('a patch to a new file begins with the schema modeline', async () => {
    const h = configHarness();
    await h.files.write('logins', loginsDef, 'work', { patch: { model: 'fast' } });
    const text = h.fs.snapshot().get(h.path('logins/work.yaml')) ?? '';
    expect(text.split('\n')[0]).toBe('# yaml-language-server: $schema=../.schema/logins--item.json');
    expect(text).toContain('model: fast');
  });

  test('a patch that makes the file fail its schema is refused and the file is untouched', async () => {
    const h = configHarness();
    h.fs.seed(h.path('updates.yaml'), COMMENTED);
    await h.files.reload();
    const result = await h.files.write('updates', updatesDef, undefined, { patch: { limit: 'lots' } });
    expect(result).toMatchObject({ kind: 'refused', reason: 'schema' });
    expect(h.fs.snapshot().get(h.path('updates.yaml'))).toBe(COMMENTED);
  });
});

describe('config files: collections, claims and refusals', () => {
  test('a collection reads <name>.yaml files whose name matches the def, and reports the rest', async () => {
    const h = configHarness();
    h.fs.seed(h.path('logins/work.yaml'), 'model: a\n');
    h.fs.seed(h.path('logins/Bad_Name.yaml'), 'model: b\n');
    await h.files.reload();
    const map = h.files.port('logins').collection(loginsDef) as ReadonlyMap<string, { model: string }>;
    expect([...map.keys()]).toEqual(['work']);
    expect(h.files.status().issues.some(i => i.path === 'logins/Bad_Name.yaml' && i.severity === 'warning')).toBe(true);
  });

  test('a collection item removed from disk goes out of effect; one whose removal loosens is held', async () => {
    const h = configHarness();
    await h.files.write('logins', loginsDef, 'a', 'budget: 5\n');
    await h.files.write('logins', loginsDef, 'b', 'model: z\n');
    await h.fs.remove(h.path('logins/a.yaml'));
    await h.fs.remove(h.path('logins/b.yaml'));
    await h.files.reload();
    const map = h.files.port('logins').collection(loginsDef) as ReadonlyMap<string, unknown>;
    expect([...map.keys()]).toEqual(['a']);
    expect(h.files.held().map(i => i.name)).toEqual(['a']);
  });

  test('a write names a def the plugin declared, and a name the def allows', async () => {
    const h = configHarness();
    const other = defineConfig({ file: 'other.yaml', schema: z.object({}), axis: 'use', loosens: () => [] });
    expect(await h.files.write('logins', other, undefined, 'a: 1\n')).toMatchObject({
      kind: 'refused',
      reason: 'not_declared',
    });
    expect(await h.files.write('updates', loginsDef, 'x', 'model: a\n')).toMatchObject({
      kind: 'refused',
      reason: 'not_declared',
    });
    expect(await h.files.write('logins', loginsDef, 'Bad Name', 'model: a\n')).toMatchObject({
      kind: 'refused',
      reason: 'bad_name',
    });
    expect(await h.files.write('logins', loginsDef, undefined, 'model: a\n')).toMatchObject({
      kind: 'refused',
      reason: 'bad_name',
    });
    expect(await h.files.write('updates', updatesDef, 'name', 'limit: 1\n')).toMatchObject({
      kind: 'refused',
      reason: 'bad_name',
    });
  });

  test('invalid YAML and a schema failure are refused with the reason', async () => {
    const h = configHarness();
    expect(await h.files.write('updates', updatesDef, undefined, 'limit: [')).toMatchObject({
      kind: 'refused',
      reason: 'yaml',
    });
    expect(await h.files.write('updates', updatesDef, undefined, 'bogus: 1\n')).toMatchObject({
      kind: 'refused',
      reason: 'schema',
    });
  });

  test('a plugin reads only its own defs', () => {
    const h = configHarness();
    expect(() => h.files.port('logins').file(updatesDef)).toThrow('did not declare');
    expect(() => h.files.port('updates').watch(loginsDef as never, () => undefined)).toThrow('did not declare');
  });

  test('a write whose etag moved since it was read is refused as a conflict', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const view = await h.files.read('updates', updatesDef);
    h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
    const result = await h.files.write('updates', updatesDef, undefined, 'limit: 3\n', { ifMatch: view?.etag });
    expect(result).toMatchObject({ kind: 'refused', reason: 'conflict' });
  });

  const claim = (plugin: string, def: AnyConfigDef) => ({ plugin, def });
  const build = (...defs: ReturnType<typeof claim>[]) =>
    createConfigFiles({
      home: HOME,
      fs: createMemoryHostFs(),
      clock: manualClock(),
      log: captureLog(),
      binary: 'fy',
      defs,
    });
  const schema = z.object({}).passthrough();

  test('two defs that claim one path are refused', () => {
    const file = (name: string) => defineConfig({ file: name, schema, axis: 'use', loosens: () => [] });
    const folder = (name: string) =>
      defineConfig({ collection: name, name: /^[a-z]+$/, schema, axis: 'use', loosens: () => [] });
    expect(() => build(claim('a', file('x.yaml')), claim('b', file('x.yaml')))).toThrow(ConfigPathClaimError);
    expect(() => build(claim('a', file('x.yaml')), claim('a', file('x.yaml')))).toThrow(ConfigPathClaimError);
    expect(() => build(claim('a', folder('logins')), claim('b', folder('logins')))).toThrow(ConfigPathClaimError);
    expect(() => build(claim('a', folder('logins')), claim('b', file('logins/x.yaml')))).toThrow(ConfigPathClaimError);
    expect(() => build(claim('a', folder('claude')), claim('b', folder('claude/hooks')))).toThrow(ConfigPathClaimError);
    expect(() => build(claim('a', file('x.yaml')), claim('b', folder('x.yaml')))).toThrow(ConfigPathClaimError);
    expect(() => build(claim('a', file('x.yaml')), claim('b', file('y.yaml')), claim('c', folder('z')))).not.toThrow();
  });

  test('a file and a folder of one stem publish distinct schema names (F-0142)', async () => {
    const file = defineConfig({ file: 'runtimes.yaml', schema, axis: 'use', loosens: () => [] });
    const folder = defineConfig({
      collection: 'runtimes',
      name: /^[a-z]+$/,
      schema,
      axis: 'use',
      loosens: () => [],
    });
    expect(schemaFileName(file)).not.toBe(schemaFileName(folder));
    const memory = createMemoryHostFs();
    const files = createConfigFiles({
      home: HOME,
      fs: memory,
      clock: manualClock(),
      log: captureLog(),
      binary: 'fy',
      defs: [claim('runtimes', file), claim('runtimes', folder)],
    });
    await files.publishSchemas();
    const published = [...memory.snapshot().keys()].filter(p => p.includes('/.schema/')).toSorted();
    expect(published).toEqual([
      `${HOME}/config/.schema/.published.json`,
      `${HOME}/config/.schema/runtimes--item.json`,
      `${HOME}/config/.schema/runtimes.json`,
    ]);
    expect(memory.snapshot().get(`${HOME}/config/.schema/.published.json`)).toBe(
      '["runtimes--item.json","runtimes.json"]\n',
    );
  });

  test('two defs that would publish one schema name are refused at declaration, in a sentence (F-0142)', () => {
    const file = (name: string) => defineConfig({ file: name, schema, axis: 'use', loosens: () => [] });
    // `a/b.yaml` and `a--b.yaml` are different paths, but both flatten to a--b.json
    expect(() => build(claim('a', file('a/b.yaml')), claim('b', file('a--b.yaml')))).toThrow(
      /would both publish the editor schema \.schema\/a--b\.json/u,
    );
  });

  test('BG-007 the clash sentence names both plugins and both paths, so the owner knows which two clash (F-0142)', () => {
    const file = (name: string) => defineConfig({ file: name, schema, axis: 'use', loosens: () => [] });
    expect(() => build(claim('first', file('a/b.yaml')), claim('second', file('a--b.yaml')))).toThrow(
      'first (a/b.yaml) and second (a--b.yaml) would both publish the editor schema .schema/a--b.json, so one would hide the other; rename one of them',
    );
  });

  test('BG-007 a clash where one side is a collection is refused, whichever side comes first (F-0142)', () => {
    const file = defineConfig({ file: 'x--item.yaml', schema, axis: 'use', loosens: () => [] });
    const folder = defineConfig({ collection: 'x', name: /^[a-z]+$/, schema, axis: 'use', loosens: () => [] });
    // a collection's schema is `x--item.json`, which is also the stem of the file `x--item.yaml`
    expect(schemaFileName(file)).toBe(schemaFileName(folder));
    const sentence =
      'a (x--item.yaml) and b (x/) would both publish the editor schema .schema/x--item.json, so one would hide the other; rename one of them';
    expect(() => build(claim('a', file), claim('b', folder))).toThrow(sentence);
    expect(() => build(claim('b', folder), claim('a', file))).toThrow(
      'b (x/) and a (x--item.yaml) would both publish the editor schema .schema/x--item.json, so one would hide the other; rename one of them',
    );
  });

  test('a path that leaves config/ or hides is refused', () => {
    const file = (name: string) => defineConfig({ file: name, schema, axis: 'use', loosens: () => [] });
    for (const bad of ['../x.yaml', '/x.yaml', '.schema/x.yaml', 'a//b.yaml', 'x.json'])
      expect(() => build(claim('a', file(bad)))).toThrow(ConfigPathClaimError);
  });
});

describe('config files: live reading and watching', () => {
  test.each([false, true])(
    'effective changes notify listeners before pending diagnostics (failure: %s)',
    async fails => {
      const memory = createMemoryHostFs();
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let pause = false;
      const fs = new Proxy(memory, {
        get(target, key) {
          if (key === 'list')
            return async (path: string) => {
              if (pause && path === `${HOME}/config`) {
                // The reload's earlier fingerprint scan must complete; pause only its post-publication diagnostics.
                if (limitOf(h) === 4) {
                  entered.resolve();
                  await release.promise;
                  if (fails) throw new Error('diagnostics unavailable');
                }
              }
              return await target.list(path);
            };
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const h = configHarness(fs);
      h.fs.seed(h.path('updates.yaml'), 'limit: 5\n');
      await h.files.reload();
      const seen: number[] = [];
      h.files.port('updates').watch(updatesDef, () => seen.push(limitOf(h) as number));
      h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
      pause = true;
      const loading = h.files.reload();
      await entered.promise;
      try {
        expect(limitOf(h)).toBe(4);
        expect(seen).toEqual([4]);
      } finally {
        release.resolve();
        await loading;
      }
      expect(seen).toEqual([4]);
    },
  );

  test('a listener still hears a reload whose folder could not be listed for stray files (BG-010)', async () => {
    const memory = createMemoryHostFs();
    let listing = 'works';
    const fs = new Proxy(memory, {
      get(target, key) {
        if (key === 'list')
          return async (path: string) => {
            if (listing === 'fails' && path === `${HOME}/config`) throw new Error('EACCES: permission denied');
            return await target.list(path);
          };
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const h = configHarness(fs);
    h.fs.seed(h.path('updates.yaml'), 'limit: 5\n');
    let heard = 0;
    h.files.port('updates').watch(updatesDef as never, () => {
      heard += 1;
    });
    await h.files.reload();
    listing = 'fails';
    h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
    await h.files.reload();
    expect(heard).toBe(1);
    expect(limitOf(h)).toBe(4);
    const said = h.files.status().issues.find(issue => issue.message.includes('could not be listed'));
    expect(said?.severity).toBe('warning');
    expect(said?.message).toContain('EACCES');
  });

  test('a listener hears a reload that moved its file, and not the first reload', async () => {
    const h = configHarness();
    h.fs.seed(h.path('updates.yaml'), 'limit: 5\n');
    let heard = 0;
    h.files.port('updates').watch(updatesDef as never, () => {
      heard += 1;
    });
    await h.files.reload();
    expect(heard).toBe(0);
    await h.files.reload();
    expect(heard).toBe(0);
    h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
    await h.files.reload();
    expect(heard).toBe(1);
    const cancel = h.files.port('updates').watch(updatesDef as never, () => {
      heard += 10;
    });
    cancel();
    h.fs.seed(h.path('updates.yaml'), 'limit: 3\n');
    await h.files.reload();
    expect(heard).toBe(2);
  });

  test('a listener is not told about an edit that is held: nothing moved in effect', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    let heard = 0;
    h.files.port('updates').watch(updatesDef as never, () => {
      heard += 1;
    });
    await h.files.write('updates', updatesDef, undefined, 'limit: 50\n');
    expect(heard).toBe(0);
  });

  test('a failing listener does not stop the others or the reload', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    let heard = 0;
    h.files.port('updates').watch(updatesDef as never, () => {
      throw new Error('listener bug');
    });
    h.files.port('updates').watch(updatesDef as never, () => {
      heard += 1;
    });
    h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
    await h.files.reload();
    expect(heard).toBe(1);
    expect(h.log.lines.some(line => line.includes('listener bug'))).toBe(true);
  });

  test('an edit landing between boot reload and the watcher being armed is reloaded, not taken as the baseline', async () => {
    // #1593 (v4 4.291.13): the first fingerprint was the baseline, so an edit made while boot published its schemas
    // (after the reload, before startWatching) was never seen. The baseline is the tree as the boot reload read it.
    const h = configHarness();
    h.fs.seed(h.path('updates.yaml'), 'limit: 5\n');
    await h.files.reload();
    expect(limitOf(h)).toBe(5);
    h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
    const stop = h.files.startWatching();
    await new Promise(resolve => setTimeout(resolve, 5));
    h.clock.advance(100);
    h.clock.advance(1_000);
    await new Promise(resolve => setTimeout(resolve, 5));
    h.clock.advance(400);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(limitOf(h)).toBe(4);
    stop();
  });

  /** A memory filesystem whose `info` of the updates file can be made to fail, as an EACCES on one file does. */
  const statDeniable = () => {
    const memory = createMemoryHostFs();
    const state = { denied: false };
    const fs = new Proxy(memory, {
      get(target, key) {
        if (key === 'info')
          return async (path: string) => {
            if (state.denied && path === `${HOME}/config/updates.yaml`) throw new Error('EACCES: permission denied');
            return await target.info(path);
          };
        const got = Reflect.get(target, key) as unknown;
        return typeof got === 'function' ? (got as (...args: unknown[]) => unknown).bind(target) : got;
      },
    });
    return { fs, state };
  };

  test('a config file that cannot be statted does not fail the first reload: the accepted version stays in effect', async () => {
    const { fs, state } = statDeniable();
    const h = configHarness(fs);
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const restarted = h.restart();
    state.denied = true;
    await restarted.reload();
    expect((restarted.port('updates').file(updatesDef) as { limit: number } | undefined)?.limit).toBe(5);
    expect(restarted.status().issues.length).toBeGreaterThan(0);
  });

  test('when boot could not fingerprint the tree, an edit made after boot is still reloaded by the watcher', async () => {
    const { fs, state } = statDeniable();
    const h = configHarness(fs);
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const restarted = h.restart();
    state.denied = true;
    await restarted.reload();
    state.denied = false;
    h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
    const stop = restarted.startWatching();
    await new Promise(resolve => setTimeout(resolve, 5));
    h.clock.advance(100);
    h.clock.advance(1_000);
    await new Promise(resolve => setTimeout(resolve, 5));
    h.clock.advance(400);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect((restarted.port('updates').file(updatesDef) as { limit: number } | undefined)?.limit).toBe(4);
    stop();
  });

  test('startWatching reloads after the tree has been quiet, and stops when told', async () => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const stop = h.files.startWatching();
    await new Promise(resolve => setTimeout(resolve, 5));
    h.clock.advance(100);
    h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
    h.clock.advance(1_000);
    await new Promise(resolve => setTimeout(resolve, 5));
    h.clock.advance(400);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(limitOf(h)).toBe(4);
    stop();
  });

  test('J-0096 a login file edited on disk is not seen by a read until the watcher reloads, and is seen after', async () => {
    // v4's watched document cached its read until the file watch said it changed. In 5.0 the kernel holds that cache:
    // readers get the answer of the LAST reload, and the watcher's reload is what lets go of it.
    const h = configHarness();
    await h.files.write('logins', loginsDef, 'work', 'model: a\n');
    const idsOf = () => [...h.files.port('logins').collection(loginsDef).keys()].toSorted();
    expect(idsOf()).toEqual(['work']);
    const stop = h.files.startWatching();
    await new Promise(resolve => setTimeout(resolve, 5));
    h.clock.advance(100);

    h.fs.seed(h.path('logins/home.yaml'), 'model: b\n');
    // Nothing has reloaded yet: the very next read still shows the last reload's snapshot.
    expect(idsOf()).toEqual(['work']);

    h.clock.advance(1_000);
    await new Promise(resolve => setTimeout(resolve, 5));
    h.clock.advance(400);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(idsOf()).toEqual(['home', 'work']);
    stop();
  });

  test('publishSchemas writes one JSON Schema per def, only when it changed', async () => {
    const h = configHarness();
    await h.files.publishSchemas();
    expect([...h.fs.snapshot().keys()].filter(p => p.includes('/.schema/')).toSorted()).toEqual([
      h.path('.schema/.published.json'),
      h.path('.schema/logins--item.json'),
      h.path('.schema/updates.json'),
    ]);
    const before = h.fs.snapshot().get(h.path('.schema/updates.json'));
    expect(before).toContain('"limit"');
    await h.files.publishSchemas();
    expect(h.fs.snapshot().get(h.path('.schema/updates.json'))).toBe(before);
  });
});
