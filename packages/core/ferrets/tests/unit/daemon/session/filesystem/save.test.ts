import { createHash } from 'node:crypto';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  FsError,
  SaveLocks,
  SaveRefusal,
  type SaveHooks,
  type SessionFileWriter,
  SessionFilesystem,
} from '../../../../../daemon/lib/session/filesystem/index.ts';
import { FAKE_ROOT, FakeRootPinner, FakeSessionGit, textFile, treeOf, type FakeTree } from './support.ts';

/**
 * A person's SAVE, at the domain: every refusal once, the 409, the repeat, the late look, and the exact bytes written.
 * The kernel's own write (atomic, no link, mode kept) is proved on a real disk in the integration test beside the route.
 */
const CWD = '/home/kirin/session';
const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

class FakeWriter implements SessionFileWriter {
  readonly calls: { readonly rel: string; readonly bytes: Uint8Array }[] = [];
  async replace(rel: string, bytes: Uint8Array, lastLook?: () => Promise<void>): Promise<void> {
    // The kernel asks the last look after the new file is made and right before the rename; a throw replaces nothing.
    await lastLook?.();
    this.calls.push({ rel, bytes });
  }
}

const saver = (tree: FakeTree, root: ConstructorParameters<typeof FakeRootPinner>[0] = {}, ignored: string[] = []) => {
  const pinner = new FakeRootPinner({ tree, ...root });
  const writer = new FakeWriter();
  const git = new FakeSessionGit({ ignoredPaths: (_cwd, rels) => new Set(rels.filter(rel => ignored.includes(rel))) });
  return { filesystem: new SessionFilesystem(pinner, git, undefined, undefined, writer), pinner, writer };
};
const hooksOf = (holds = false, more: Partial<SaveHooks> = {}): SaveHooks => ({
  locks: new SaveLocks(),
  holdsValue: async () => holds,
  ...more,
});
const refusal = async <E extends Error>(kind: new (...args: never[]) => E, act: () => Promise<unknown>): Promise<E> => {
  try {
    await act();
  } catch (error) {
    if (error instanceof kind) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

const OLD = 'one\ntwo\n';

describe('SessionFilesystem.saveFile', () => {
  it('should write exactly the text sent (CRLF, BOM, no final newline) and answer its version', async () => {
    const { filesystem, writer } = saver(treeOf(['a.txt', textFile(OLD)]));
    const sent = '\uFEFFone\r\ntwo';

    const version = await filesystem.saveFile(CWD, 'a.txt', { content: sent, version: sha(OLD) }, hooksOf());

    should(writer.calls.length).eql(1);
    should(Buffer.from(writer.calls[0]?.bytes ?? []).toString('utf8')).eql(sent);
    should([...(writer.calls[0]?.bytes ?? [])].slice(0, 3)).eql([0xef, 0xbb, 0xbf]);
    should(version).eql(sha(sent));
  });

  it('should pin behind the agent fence, so a save reaches no state home and no second name', async () => {
    const { filesystem, pinner } = saver(treeOf(['a.txt', textFile(OLD)]));
    await filesystem.saveFile(CWD, 'a.txt', { content: 'x', version: sha(OLD) }, hooksOf());
    should(pinner.pinOptions[0]).eql({ fence: 'agent' });
  });

  it('should refuse with 409 changed, the current text and its version, and write nothing', async () => {
    const { filesystem, writer } = saver(treeOf(['a.txt', textFile('a ferret wrote this\n')]));
    const error = await refusal(SaveRefusal, async () => {
      await filesystem.saveFile(CWD, 'a.txt', { content: 'mine', version: sha(OLD) }, hooksOf());
    });
    should(error.code).eql('changed');
    should(error.current).eql({ content: 'a ferret wrote this\n', version: sha('a ferret wrote this\n') });
    should(writer.calls).eql([]);
  });

  it('should answer a repeated save as saved, whatever version it was made from, and write nothing', async () => {
    const { filesystem, writer } = saver(treeOf(['a.txt', textFile('mine')]));
    const version = await filesystem.saveFile(CWD, 'a.txt', { content: 'mine', version: sha(OLD) }, hooksOf());
    should(version).eql(sha('mine'));
    should(writer.calls).eql([]);
  });

  it('should refuse a change seen at the last look, naming it and writing nothing', async () => {
    const file = textFile(OLD);
    const { filesystem, writer } = saver(treeOf(['a.txt', file]));
    // A ferret writes in place between the first look and the write: the same descriptor now reads other bytes.
    const hooks = hooksOf(false, {
      beforeWrite: async () => {
        (file.bytes as Uint8Array)[0] = 0x58;
      },
    });
    const error = await refusal(SaveRefusal, async () => {
      await filesystem.saveFile(CWD, 'a.txt', { content: 'mine', version: sha(OLD) }, hooks);
    });
    should(error.code).eql('changed');
    should(error.current).be.undefined();
    should(writer.calls).eql([]);
  });

  it('should refuse a change made after the early look, at the last look, and write nothing', async () => {
    const file = textFile(OLD);
    const { filesystem, writer } = saver(treeOf(['a.txt', file]));
    const hooks = hooksOf(false, {
      afterEarlyLook: async () => {
        (file.bytes as Uint8Array)[0] = 0x58;
      },
    });
    const error = await refusal(SaveRefusal, async () => {
      await filesystem.saveFile(CWD, 'a.txt', { content: 'mine', version: sha(OLD) }, hooks);
    });
    should(error.code).eql('changed');
    should(writer.calls).eql([]);
  });

  it('should refuse a name that walks to another file at the last look, even when the bytes are the same', async () => {
    const tree = treeOf(['a.txt', textFile(OLD)]);
    const { filesystem, writer } = saver(tree);
    const hooks = hooksOf(false, {
      afterEarlyLook: async () => {
        tree.set('a.txt', textFile(OLD, { identities: [{ dev: 9n, ino: 9n, ctimeNs: 1n, mode: 0o40755 }] }));
      },
    });
    const error = await refusal(SaveRefusal, async () => {
      await filesystem.saveFile(CWD, 'a.txt', { content: 'mine', version: sha(OLD) }, hooks);
    });
    should(error.code).eql('changed');
    should(writer.calls).eql([]);
  });

  it('should refuse a name that cannot be walked at the last look (gone, or a link now), and write nothing', async () => {
    const tree = treeOf(['a.txt', textFile(OLD)]);
    const { filesystem, writer } = saver(tree);
    const hooks = hooksOf(false, {
      afterEarlyLook: async () => {
        tree.set('a.txt', { type: 'file', error: new FsError('not_a_file', 'a link now') });
      },
    });
    const error = await refusal(SaveRefusal, async () => {
      await filesystem.saveFile(CWD, 'a.txt', { content: 'mine', version: sha(OLD) }, hooks);
    });
    should(error.code).eql('changed');
    should(writer.calls).eql([]);
  });

  // A ferret that only REWROTE the file must never make the save say it was deleted: a name that reaches another file (a
  // rename) or the same file with a new change time (a write in place), after the first checks, is "changed" (409).
  const rewrites: readonly [string, (tree: FakeTree) => void][] = [
    [
      'another file now (a rename over the name)',
      tree => tree.set('a.txt', textFile(OLD, { identities: [{ dev: 9n, ino: 9n, ctimeNs: 1n, mode: 0o100644 }] })),
    ],
    [
      'the same file with a new change time (a write in place)',
      tree => tree.set('a.txt', textFile(OLD, { identities: [{ dev: 1n, ino: 1n, ctimeNs: 99n, mode: 0o100644 }] })),
    ],
  ];
  for (const [name, rewrite] of rewrites)
    it(`should answer 409 changed, not "not found", when ${name} after the first checks, and write nothing`, async () => {
      const tree = treeOf([
        'a.txt',
        textFile(OLD, { identities: [{ dev: 1n, ino: 1n, ctimeNs: 1n, mode: 0o100644 }] }),
      ]);
      const { filesystem, writer } = saver(tree);
      const hooks = hooksOf(false, { afterValidation: async () => rewrite(tree) });
      const error = await refusal(SaveRefusal, async () => {
        await filesystem.saveFile(CWD, 'a.txt', { content: 'mine', version: sha(OLD) }, hooks);
      });
      should(error.code).eql('changed');
      should(writer.calls).eql([]);
    });

  it('should stay "not found" when the name is gone after the first checks (nothing is at it)', async () => {
    const tree = treeOf(['a.txt', textFile(OLD, { identities: [{ dev: 1n, ino: 1n, ctimeNs: 1n, mode: 0o100644 }] })]);
    const { filesystem, writer } = saver(tree);
    const hooks = hooksOf(false, { afterValidation: async () => void tree.delete('a.txt') });
    const error = await refusal(FsError, async () => {
      await filesystem.saveFile(CWD, 'a.txt', { content: 'mine', version: sha(OLD) }, hooks);
    });
    should(error.code).eql('not_found');
    should(writer.calls).eql([]);
  });

  it('should answer 409 changed when the write finds no leaf but a file is at the name again, and "not found" when none is', async () => {
    for (const [fileThere, want] of [
      [true, 'changed'],
      [false, 'not_found'],
    ] as const) {
      const tree = treeOf(['a.txt', textFile(OLD)]);
      const pinner = new FakeRootPinner({ tree });
      const writer: SessionFileWriter = {
        replace: async () => {
          // The kernel could not find the leaf at the moment of the write (the ferret's own replace was in flight).
          if (!fileThere) tree.delete('a.txt');
          throw new FsError('not_found', 'a.txt is gone, and a save never makes a file');
        },
      };
      const filesystem = new SessionFilesystem(pinner, new FakeSessionGit(), undefined, undefined, writer);
      const error = await refusal(Error, async () => {
        await filesystem.saveFile(CWD, 'a.txt', { content: 'mine', version: sha(OLD) }, hooksOf());
      });
      should(error instanceof SaveRefusal ? error.code : (error as FsError).code).eql(want);
    }
  });

  it('should refuse a file that holds a vault value before saying anything about versions', async () => {
    const { filesystem, writer } = saver(treeOf(['a.txt', textFile(OLD)]));
    const error = await refusal(SaveRefusal, async () => {
      await filesystem.saveFile(CWD, 'a.txt', { content: 'mine', version: sha('other') }, hooksOf(true));
    });
    should(error.code).eql('holds_secret');
    should(error.current).be.undefined();
    should(writer.calls).eql([]);
  });

  it('should never recreate a file that is gone', async () => {
    const { filesystem, writer } = saver(treeOf());
    const error = await refusal(FsError, async () => {
      await filesystem.saveFile(CWD, 'gone.txt', { content: 'x', version: sha(OLD) }, hooksOf());
    });
    should(error.code).eql('not_found');
    should(writer.calls).eql([]);
  });

  const gates: readonly [string, string, FakeTree, Parameters<typeof saver>[1], string[], string][] = [
    ['the denylist', '.env', treeOf(['.env', textFile('K=1')]), {}, [], 'denied'],
    ['gitignore', 'out.log', treeOf(['out.log', textFile('x')]), {}, ['out.log'], 'ignored'],
    ['a directory', 'dir', treeOf(['dir', { type: 'dir' }]), {}, [], 'not_a_file'],
    ['a second name', 'a.txt', treeOf(['a.txt', textFile(OLD, { links: 2 })]), {}, [], 'denied'],
    [
      'the state home',
      'a.txt',
      treeOf(['a.txt', textFile(OLD)]),
      { fence: { homes: [`${FAKE_ROOT}/a.txt`], identities: [] } },
      [],
      'denied',
    ],
    ['a .git folder', 'sub/.git/config', treeOf(['sub/.git/config', textFile('[core]')]), {}, [], 'denied'],
  ];
  for (const [name, path, tree, root, ignored, code] of gates)
    it(`should refuse ${name} and write nothing`, async () => {
      const { filesystem, writer } = saver(tree, root, ignored);
      const error = await refusal(FsError, async () => {
        await filesystem.saveFile(CWD, path, { content: 'x', version: sha('x') }, hooksOf());
      });
      should(error.code).eql(code);
      should(writer.calls).eql([]);
    });

  const texts: readonly [string, string][] = [
    ['a lone surrogate', 'a\ud800b'],
    ['a NUL', 'a\u0000b'],
  ];
  for (const [name, content] of texts)
    it(`should refuse ${name} before any pin is taken`, async () => {
      const { filesystem, pinner } = saver(treeOf(['a.txt', textFile(OLD)]));
      const error = await refusal(SaveRefusal, async () => {
        await filesystem.saveFile(CWD, 'a.txt', { content, version: sha(OLD) }, hooksOf());
      });
      should(error.code).eql('invalid_content');
      should(pinner.pinnedCwds).eql([]);
    });

  it('should refuse text over the limit before any pin is taken', async () => {
    const { filesystem, pinner } = saver(treeOf(['a.txt', textFile(OLD)]));
    const error = await refusal(SaveRefusal, async () => {
      await filesystem.saveFile(CWD, 'a.txt', { content: 'x'.repeat(1024 * 1024 + 1), version: sha(OLD) }, hooksOf());
    });
    should(error.code).eql('too_large');
    should(pinner.pinnedCwds).eql([]);
  });

  it('should refuse a current file that is binary or too large to have been opened', async () => {
    const binary = saver(treeOf(['a.bin', { type: 'file', bytes: new Uint8Array([0x61, 0x00, 0x62]) }]));
    const large = saver(treeOf(['big.txt', textFile(OLD, { size: 2 * 1024 * 1024 })]));
    for (const [subject, path, code] of [
      [binary, 'a.bin', 'not_text'],
      [large, 'big.txt', 'too_large'],
    ] as const) {
      const error = await refusal(SaveRefusal, async () => {
        await subject.filesystem.saveFile(CWD, path, { content: 'x', version: sha(OLD) }, hooksOf());
      });
      should(error.code).eql(code);
      should(subject.writer.calls).eql([]);
    }
  });

  it('should refuse the whole save on a daemon with no writer', async () => {
    const filesystem = new SessionFilesystem(
      new FakeRootPinner({ tree: treeOf(['a.txt', textFile(OLD)]) }),
      new FakeSessionGit(),
    );
    const error = await refusal(FsError, async () => {
      await filesystem.saveFile(CWD, 'a.txt', { content: 'x', version: sha(OLD) }, hooksOf());
    });
    should(error.code).eql('unsupported');
  });
});

describe('one save at a time per real file, whatever root names it', () => {
  it('should hold a save of /repo/sub/f.txt and a save of f.txt from a root at /repo/sub to one lock', async () => {
    const tree = () => treeOf(['f.txt', textFile(OLD)], ['sub/f.txt', textFile(OLD)]);
    const outer = saver(tree(), { rootReal: '/repo' });
    const inner = saver(tree(), { rootReal: '/repo/sub' });
    const locks = new SaveLocks();
    const seen: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>(open => {
      release = open;
    });
    const first = outer.filesystem.saveFile(
      CWD,
      'sub/f.txt',
      { content: 'a', version: sha(OLD) },
      {
        locks,
        holdsValue: async () => false,
        beforeWrite: async () => {
          seen.push('outer');
          await gate;
        },
      },
    );
    while (!seen.includes('outer')) await new Promise(next => setTimeout(next, 2));
    const second = inner.filesystem.saveFile(
      CWD,
      'f.txt',
      { content: 'b', version: sha(OLD) },
      { locks, holdsValue: async () => false, beforeWrite: async () => void seen.push('inner') },
    );
    await new Promise(next => setTimeout(next, 30));
    should(seen).eql(['outer']);
    release();
    await Promise.all([first, second]);
    should(seen).eql(['outer', 'inner']);
  });
});

describe('SaveLocks', () => {
  it('should run two saves of one file one after the other, and two files side by side', async () => {
    const locks = new SaveLocks();
    const order: string[] = [];
    const step = (name: string, wait: number) => async () => {
      order.push(`${name}:in`);
      await new Promise(done => setTimeout(done, wait));
      order.push(`${name}:out`);
    };
    await Promise.all([locks.run('a', step('1', 20)), locks.run('a', step('2', 0)), locks.run('b', step('3', 0))]);
    should(order.indexOf('1:out')).be.below(order.indexOf('2:in'));
    should(order.indexOf('3:in')).be.below(order.indexOf('1:out'));
  });

  it('should go on after a save that failed', async () => {
    const locks = new SaveLocks();
    await locks.run('a', async () => Promise.reject(new Error('no'))).catch(() => undefined);
    should(await locks.run('a', async () => 'next')).eql('next');
  });
});
