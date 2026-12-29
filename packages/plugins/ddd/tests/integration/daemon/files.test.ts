import { describe, expect, test } from 'bun:test';
import type { RootsPort, StatePort } from '@ferretry/kernel/contract';
import { PlaceSentenceSchema } from '@ferretry/core-asks/contract';
import { WorkFolderContexts } from '../../../daemon/adapters/context-files.ts';
import { MarkFiles } from '../../../daemon/adapters/mark-files.ts';
import { SHOP } from '../../support/shop.ts';

const FERRET = 'f-own' as never;
type Entry = string | 'folder' | Error;
/** A work folder with the files given; a path in `refused` is one the fence does not let through. */
const folder = (entries: Readonly<Record<string, Entry>>, refused: readonly string[] = []) => {
  const asked: string[] = [];
  const roots = {
    root: (name: string, scope: unknown) => {
      expect([name, scope]).toEqual(['work', { ferret: FERRET }]);
      return {
        resolve: (path: string) => {
          asked.push(path);
          return refused.includes(path) ? { ok: false, error: 'outside' } : { ok: true, value: path };
        },
        stat: async (path: string) => {
          const entry = entries[path];
          return entry === undefined ? undefined : { kind: entry === 'folder' ? 'directory' : 'file' };
        },
        readText: async (path: string) => {
          const entry = entries[path];
          if (entry instanceof Error) throw entry;
          return entry as string;
        },
      };
    },
  } as unknown as Pick<RootsPort, 'root'>;
  return { files: new WorkFolderContexts(roots), asked };
};

describe('the contexts file in a project', () => {
  test('is the first one of the four places; nothing else is looked at', async () => {
    const { files, asked } = folder(
      { 'CONTEXTS.yaml': 'folder', 'docs/standards/CONTEXTS.yaml': SHOP, 'docs/domain/CONTEXTS.yaml': 'contexts: {}' },
      ['docs/CONTEXTS.yaml'],
    );
    const read = await files.read(FERRET);
    expect([read.file, read.contexts.length, read.notes]).toEqual(['docs/standards/CONTEXTS.yaml', 3, []]);
    expect(asked).toEqual(['CONTEXTS.yaml', 'docs/CONTEXTS.yaml', 'docs/standards/CONTEXTS.yaml']);
  });

  test('none: one piece of advice that fits the place after a verb', async () => {
    const read = await folder({}).files.read(FERRET);
    expect([read.file, read.contexts]).toEqual([undefined, []]);
    expect(read.notes[0]).toContain('it has no CONTEXTS.yaml');
    expect(PlaceSentenceSchema.safeParse(read.notes[0]).success).toBe(true);
  });

  test('one that cannot be opened is said, and no other place is tried in its stead', async () => {
    const { files } = folder({ 'CONTEXTS.yaml': new Error('no'), 'docs/CONTEXTS.yaml': SHOP });
    expect(await files.read(FERRET)).toEqual({
      file: 'CONTEXTS.yaml',
      contexts: [],
      notes: ['CONTEXTS.yaml could not be opened, so no context is known here.'],
    });
  });
});

describe('the marks on the disk', () => {
  test('one that cannot be read, or is gone since the list, takes only itself away', async () => {
    const warned: unknown[] = [];
    const good = { format: 1, contexts: [{ name: 'Orders', desc: 'd', folders: [], uses: [] }], crossings: [] };
    const files = new MarkFiles(
      {
        list: async () => ['F1', 'F2', 'F3'],
        read: async (_def: unknown, id: string) =>
          id === 'F1'
            ? { ok: true, value: good }
            : id === 'F2'
              ? { ok: false, error: {} }
              : { ok: true, value: undefined },
      } as unknown as StatePort,
      { warn: (_line: string, detail: unknown) => warned.push(detail) } as never,
    );
    expect([...(await files.all()).keys()]).toEqual(['F1']);
    expect(warned).toEqual([{ id: 'F2' }]);
  });

  test('is one file for each thing, with its topic only when it has one, and is removed by its id', async () => {
    const done: unknown[] = [];
    const files = new MarkFiles(
      {
        write: async (_def: unknown, value: unknown, id: string) => done.push([id, value]),
        remove: async (_def: unknown, id: string) => done.push(id),
      } as unknown as StatePort,
      { warn: () => undefined } as never,
    );
    await files.write('F1', { contexts: [], crossings: [], topic: 'A7' });
    await files.write('F2', { contexts: [], crossings: [] });
    await files.remove('F1');
    expect(done).toEqual([
      ['F1', { format: 1, contexts: [], crossings: [], topic: 'A7' }],
      ['F2', { format: 1, contexts: [], crossings: [] }],
      'F1',
    ]);
  });
});
