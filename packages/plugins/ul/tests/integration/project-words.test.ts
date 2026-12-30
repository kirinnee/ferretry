import { describe, expect, test } from 'bun:test';
import type { RootHandle } from '@ferretry/kernel/contract';
import { ProjectWordFiles } from '../../daemon/adapters/project-words.ts';

interface Held {
  text: string;
  mtimeMs: number;
}

/** A project folder as a map of relative places; `opens` counts the files really read. */
const folder = (files: Record<string, Held>, refused: readonly string[] = []) => {
  const state = { opens: 0, reads: 0, files };
  const handle = {
    resolve: (relative: string) =>
      refused.includes(relative) ? { ok: false, error: 'link_escape' } : { ok: true, value: relative },
    openBytes: async (path: string) => {
      const file = state.files[path];
      if (file === undefined) return undefined;
      state.opens += 1;
      const bytes = new TextEncoder().encode(file.text);
      return {
        stat: async () => ({ size: bytes.length, mtimeMs: file.mtimeMs }),
        read: async () => {
          state.reads += 1;
          return bytes;
        },
        close: async () => undefined,
      };
    },
  } as unknown as RootHandle;
  const said: string[] = [];
  const reader = new ProjectWordFiles(
    { root: () => handle },
    async project => (project === 'garden' ? '/work/garden' : undefined),
    what => said.push(what),
  );
  return { state, reader, said };
};
const LIST = (term: string, desc: string): string => `language:\n  ${term}:\n    desc: ${desc}\n`;

describe('the words of a project, from the UL.yaml of its repository', () => {
  test('the root list first, then docs: the nearest place keeps a name', async () => {
    const { reader } = folder({
      'UL.yaml': { text: LIST('bed', 'The root’s bed'), mtimeMs: 1 },
      'docs/UL.yaml': { text: `${LIST('bed', 'The docs’ bed')}  heap:\n    desc: Where scraps rot\n`, mtimeMs: 1 },
    });
    expect((await reader.read('garden')).map(word => [word.term, word.meaning])).toEqual([
      ['bed', 'The root’s bed'],
      ['heap', 'Where scraps rot'],
    ]);
  });

  test('a file is read again only when its size or time moved', async () => {
    const { state, reader } = folder({ 'UL.yaml': { text: LIST('bed', 'A strip of earth'), mtimeMs: 1 } });
    await reader.read('garden');
    await reader.read('garden');
    expect(state.reads).toBe(1);
    state.files['UL.yaml'] = { text: LIST('bed', 'Another meaning'), mtimeMs: 2 };
    expect((await reader.read('garden'))[0]?.meaning).toBe('Another meaning');
    expect(state.reads).toBe(2);
  });

  test('a project nobody knows, a place that is a link and a missing file give no words and no error', async () => {
    const { reader } = folder({ 'UL.yaml': { text: LIST('bed', 'm'), mtimeMs: 1 } }, ['UL.yaml']);
    expect(await reader.read('garden')).toEqual([]);
    expect(await reader.read('shed')).toEqual([]);
  });

  test('a file over 64 KB is not read, and the others of the project still are', async () => {
    const { state, reader, said } = folder({
      'UL.yaml': { text: `language:\n  bed:\n    desc: ${'x'.repeat(70_000)}\n`, mtimeMs: 1 },
      'docs/UL.yaml': { text: LIST('heap', 'Scraps'), mtimeMs: 1 },
    });
    expect((await reader.read('garden')).map(word => word.term)).toEqual(['heap']);
    expect(state.reads).toBe(1);
    expect(said).toHaveLength(1);
  });

  test('a broken file is left out and said, and never throws', async () => {
    const { reader, said } = folder({
      'UL.yaml': { text: 'language: [unclosed', mtimeMs: 1 },
      'docs/UL.yaml': { text: LIST('heap', 'Scraps'), mtimeMs: 1 },
    });
    expect((await reader.read('garden')).map(word => word.term)).toEqual(['heap']);
    expect(said.length).toBeGreaterThan(0);
  });
});

describe('a project that cannot be read', () => {
  test('a folder lookup that throws, and a file that throws, leave their words out, are said, and never throw', async () => {
    const said: string[] = [];
    const broken = new ProjectWordFiles(
      { root: () => ({}) as RootHandle },
      async () => {
        throw new Error('projects are down');
      },
      what => said.push(what),
    );
    expect(await broken.read('garden')).toEqual([]);
    const handle = {
      resolve: (relative: string) => ({ ok: true, value: relative }),
      openBytes: async () => {
        throw new Error('the disk is gone');
      },
    } as unknown as RootHandle;
    const unreadable = new ProjectWordFiles(
      { root: () => handle },
      async () => '/work/garden',
      what => said.push(what),
    );
    expect(await unreadable.read('garden')).toEqual([]);
    expect(said.some(what => what.includes('project could not be read'))).toBe(true);
    expect(said.some(what => what.includes('word list of a project could not be read'))).toBe(true);
  });
});

describe('a project of several repositories', () => {
  /** Each folder of the project holds its own files; every call says what folder it was scoped to. */
  const tree = (folders: Record<string, Record<string, Held>>) => {
    const scopes: { subfolder: string; within: string }[] = [];
    const handleOf = (files: Record<string, Held>) =>
      ({
        resolve: (relative: string) => ({ ok: true, value: relative }),
        openBytes: async (path: string) => {
          const file = files[path];
          if (file === undefined) return undefined;
          const bytes = new TextEncoder().encode(file.text);
          return {
            stat: async () => ({ size: bytes.length, mtimeMs: file.mtimeMs }),
            read: async () => bytes,
            close: async () => undefined,
          };
        },
      }) as unknown as RootHandle;
    const reader = new ProjectWordFiles(
      {
        root: (_name: string, scope?: { subfolder?: string; within?: string }) => {
          scopes.push({ subfolder: scope?.subfolder ?? '', within: scope?.within ?? '' });
          return handleOf(folders[scope?.subfolder ?? ''] ?? {});
        },
      },
      async project => (project === 'garden' ? '/work/garden' : undefined),
    );
    return { reader, scopes };
  };

  test('each repository reads its own list, always anchored at the project folder, and the project folder its own', async () => {
    const { reader, scopes } = tree({
      '/work/garden/api': { 'UL.yaml': { text: LIST('bed', 'The api’s bed'), mtimeMs: 1 } },
      '/work/garden/web': { 'UL.yaml': { text: LIST('bed', 'The web’s bed'), mtimeMs: 1 } },
      '/work/garden': { 'UL.yaml': { text: LIST('heap', 'Scraps of the project'), mtimeMs: 1 } },
    });
    expect((await reader.read('garden|api')).map(word => word.meaning)).toEqual(['The api’s bed']);
    expect((await reader.read('garden|web')).map(word => word.meaning)).toEqual(['The web’s bed']);
    expect((await reader.read('garden')).map(word => word.term)).toEqual(['heap']);
    expect(scopes.every(scope => scope.within === '/work/garden')).toBe(true);
    expect(scopes.map(scope => scope.subfolder)).toEqual(['/work/garden/api', '/work/garden/web', '/work/garden']);
  });

  test('a repository nobody lists, or of a project nobody knows, has no words', async () => {
    const { reader } = tree({});
    expect(await reader.read('garden|nothing')).toEqual([]);
    expect(await reader.read('shed|api')).toEqual([]);
  });
});

describe('the words of a part of a project', () => {
  const FILE = `language:\n  seedling:\n    desc: A young plant.\nparts:\n  Orders:\n    seedling:\n      desc: A tray on an order.\n    basket:\n      desc: What a customer has picked.\n  Stock:\n    shelf:\n      desc: Where the trays stand.\n`;
  const DOCS = `parts:\n  ORDERS:\n    basket:\n      desc: The docs' basket.\n    invoice:\n      desc: What is sent after.\n`;

  test('a part is read by its key, the nearest file keeps a word, each word says its part, and the whole project is untouched', async () => {
    const { reader } = folder({
      'UL.yaml': { text: FILE, mtimeMs: 1 },
      'docs/UL.yaml': { text: DOCS, mtimeMs: 1 },
    });
    expect((await reader.read('garden\u0001orders')).map(word => [word.term, word.meaning, word.space])).toEqual([
      ['seedling', 'A tray on an order.', 'Orders'],
      ['basket', 'What a customer has picked.', 'Orders'],
      ['invoice', 'What is sent after.', 'ORDERS'],
    ]);
    expect((await reader.read('garden\u0001stock')).map(word => word.term)).toEqual(['shelf']);
    expect((await reader.read('garden')).map(word => [word.term, word.space])).toEqual([['seedling', undefined]]);
  });

  test('a part nobody writes, or of a project nobody knows, has no words; the file is read once for the part and the project together', async () => {
    const { state, reader } = folder({ 'UL.yaml': { text: FILE, mtimeMs: 1 } });
    expect(await reader.read('garden\u0001nothing')).toEqual([]);
    expect(await reader.read('shed\u0001orders')).toEqual([]);
    await reader.read('garden\u0001orders');
    await reader.read('garden');
    expect(state.reads).toBe(1);
  });

  test("a part of a repository reads the repository's file, anchored at the project folder as the whole project is", async () => {
    const scopes: { subfolder: string; within: string }[] = [];
    const files: Record<string, Held> = { 'UL.yaml': { text: FILE, mtimeMs: 1 } };
    const handle = {
      resolve: (relative: string) => ({ ok: true, value: relative }),
      openBytes: async (path: string) => {
        const file = files[path];
        if (file === undefined) return undefined;
        const bytes = new TextEncoder().encode(file.text);
        return {
          stat: async () => ({ size: bytes.length, mtimeMs: file.mtimeMs }),
          read: async () => bytes,
          close: async () => undefined,
        };
      },
    } as unknown as RootHandle;
    const reader = new ProjectWordFiles(
      {
        root: (_name: string, scope?: { subfolder?: string; within?: string }) => {
          scopes.push({ subfolder: scope?.subfolder ?? '', within: scope?.within ?? '' });
          return handle;
        },
      },
      async project => (project === 'garden' ? '/work/garden' : undefined),
    );
    expect((await reader.read('garden|api\u0001orders')).map(word => word.term)).toEqual(['seedling', 'basket']);
    expect(scopes).toEqual([{ subfolder: '/work/garden/api', within: '/work/garden' }]);
  });
});
