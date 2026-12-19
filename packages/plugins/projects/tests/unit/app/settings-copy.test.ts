import { describe, expect, it } from 'bun:test';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import type { MachineChip, ProjectGroup } from '../../../app/lib/machine-groups.ts';
import {
  carriedText,
  carriesNothing,
  COPY_REFUSED_SETTINGS,
  copyRefusal,
  ProjectSettingsSchema,
} from '../../../contract/index.ts';
import { readConfigText } from '@ferretry/std/yaml';
import {
  canReceive,
  cannotReceiveWhy,
  changes,
  copyTargets,
  diffSummary,
  LEFT_OUT_NOT_WHOLE,
  LEFT_OUT_READ_FAILED,
  lineDiff,
  planCopy,
  proposedText,
  type ReadCopyFile,
} from '../../../app/lib/settings-copy.ts';

const file = (over: Partial<ReadCopyFile> & Pick<ReadCopyFile, 'collection'>): ReadCopyFile => ({
  exists: true,
  text: 'consent:\n  merge: ask\n',
  issues: 0,
  ...over,
});

describe('planCopy', () => {
  it('sends a file that is whole and secret-free, in the contract’s order', () => {
    const plan = planCopy([
      file({ collection: 'loop-projects', text: 'review:\n  rounds: 2\n' }),
      file({ collection: 'projects' }),
    ]);
    expect(plan.send.map(entry => entry.collection)).toEqual(['projects', 'loop-projects']);
    expect(plan.leftOut).toEqual([]);
  });

  it('says nothing about a file the project does not have, or one that is empty', () => {
    const plan = planCopy([
      file({ collection: 'projects', exists: false, text: '' }),
      file({ collection: 'loop-projects', text: '  \n' }),
    ]);
    expect(plan).toEqual({ send: [], leftOut: [] });
    expect(planCopy([])).toEqual({ send: [], leftOut: [] });
  });

  it('leaves out a file that could not be read, never taking it for an absent one', () => {
    const plan = planCopy([file({ collection: 'projects', failed: true, exists: false, text: '' })]);
    expect(plan.leftOut).toEqual([{ collection: 'projects', reason: LEFT_OUT_READ_FAILED }]);
  });

  it('leaves out a file the machine does not show whole', () => {
    expect(planCopy([file({ collection: 'projects', issues: 1 })]).leftOut).toEqual([
      { collection: 'projects', reason: LEFT_OUT_NOT_WHOLE },
    ]);
  });

  it('leaves out a file that may hold a credential and never repeats it, but carries a ${secret:NAME} pointer', () => {
    const leaky = planCopy([
      file({ collection: 'loop-projects', text: 'review:\n  token: ghp_0123456789abcdef0123456789abcdef0123\n' }),
    ]);
    expect(leaky.send).toEqual([]);
    expect(JSON.stringify(leaky.leftOut)).not.toContain('ghp_');
    expect(leaky.leftOut[0]?.collection).toBe('loop-projects');
    const pointer = planCopy([
      file({ collection: 'loop-projects', text: 'review:\n  token: ${secret:REVIEW_TOKEN}\n' }),
    ]);
    expect(pointer.send).toHaveLength(1);
  });
});

describe('planCopy and the setup', () => {
  it('resolves setup anchors before removing setup, preserving every other value', () => {
    const plan = planCopy([
      file({ collection: 'projects', text: 'setup: &empty {}\nrepos: *empty\ndefaults:\n  runtime: main\n' }),
      file({ collection: 'loop-projects', text: 'review:\n  rounds: 2\n' }),
    ]);
    expect(plan.leftOut).toEqual([]);
    const read = readConfigText(plan.send[0]?.text ?? '');
    expect(read.ok && read.read.value).toEqual({ repos: {}, defaults: { runtime: 'main' } });
    expect(plan.send[1]).toEqual({ collection: 'loop-projects', text: 'review:\n  rounds: 2\n' });
  });
  it('does not carry when the setup was finished: the other machine still asks for its own account, and the rest stays', () => {
    const text =
      '# keep me\ndefaults:\n  runtime: main\nsetup:\n  completedAt: 2026-12-01T10:00:00.000Z\nconsent:\n  merge: ask\n';
    const sent = planCopy([file({ collection: 'projects', text })]).send[0]?.text ?? '';
    expect(sent).not.toContain('setup');
    expect(sent).not.toContain('completedAt');
    expect(sent).toContain('runtime: main');
    expect(sent).toContain('merge: ask');
    expect(sent).not.toContain('# keep me');
  });

  it('sends nothing for a file that held only the setup', () => {
    const text = 'setup:\n  completedAt: 2026-12-01T10:00:00.000Z\n';
    expect(planCopy([file({ collection: 'projects', text })])).toEqual({ send: [], leftOut: [] });
  });
});

describe('proposedText', () => {
  const proposed = {
    collection: 'projects' as const,
    text: 'defaults:\n  runtime: new\nsetup:\n  completedAt: 2026-12-01T10:00:00.000Z\n',
  };

  it('keeps the receiving machine’s completed setup and takes the sender’s runtime', () => {
    const result = proposedText(
      proposed,
      'setup:\n  completedAt: 2026-12-02T10:00:00.000Z\ndefaults:\n  runtime: old\n',
    );
    const read = readConfigText(result);
    expect(read.ok && read.read.value).toEqual({
      defaults: { runtime: 'new' },
      setup: { completedAt: '2026-12-02T10:00:00.000Z' },
    });
  });

  it('keeps missing setup missing for an absent or empty file and refuses non-settings targets', () => {
    for (const current of ['', '{}\n', 'null\n'])
      expect(proposedText(proposed, current)).toBe('defaults:\n  runtime: new\n');
    for (const current of ['- a\n', 'hello\n', 'setup: {completedAt: invalid}\n'])
      expect(() => proposedText(proposed, current)).toThrow('Read again');
    expect(proposedText({ collection: 'loop-projects', text: 'review: {}\n' }, '')).toBe('review: {}\n');
  });

  it('reads the target setup value through its anchor without changing any of it', () => {
    const current = 'setup: &empty {}\nrepos: *empty\n';
    const read = readConfigText(proposedText(proposed, current));
    expect(read.ok && read.read.value).toEqual({ defaults: { runtime: 'new' }, setup: {} });
  });

  it('refuses unreadable current settings rather than guessing the target setup', () => {
    expect(() => proposedText(proposed, 'setup: [unclosed')).toThrow('Read again');
  });
});

describe('carriedText', () => {
  it('serializes ordinary settings afresh, without comments', () => {
    expect(carriedText({ collection: 'projects', text: '# comment\nconsent: {merge: ask}\n' })).toBe(
      'consent:\n  merge: ask\n',
    );
  });

  it('refuses YAML errors and data that fails the Projects schema per file', () => {
    for (const text of ['- a\n- b\n', 'defaults: {runtime: 2}\n', 'unknown: true\n']) {
      expect(copyRefusal({ collection: 'projects', text })).toBe(COPY_REFUSED_SETTINGS);
      const plan = planCopy([
        file({ collection: 'projects', text }),
        file({ collection: 'loop-projects', text: 'review: {}\n' }),
      ]);
      expect(plan.leftOut).toEqual([{ collection: 'projects', reason: COPY_REFUSED_SETTINGS }]);
      expect(plan.send).toHaveLength(1);
    }
    expect(() => carriedText({ collection: 'projects', text: 'a: [unclosed\n' })).toThrow('not a settings file');
  });

  it('resolves scalar setup keys and reused anchor names before transforming plain data', () => {
    const sources = [
      'defaults:\n  runtime: &key setup\n*key :\n  completedAt: 2026-12-01T10:00:00.000Z\n',
      'defaults: &same {runtime: main}\nsetup: &same {}\nrepos: *same\n',
    ];
    const expected = [{ defaults: { runtime: 'setup' } }, { defaults: { runtime: 'main' }, repos: {} }];
    for (const [index, text] of sources.entries()) {
      const source = { collection: 'projects' as const, text };
      expect(copyRefusal(source)).toBeUndefined();
      for (const current of ['', 'setup: {completedAt: 2026-12-02T10:00:00.000Z}\n']) {
        const output = carriedText(source, current);
        const read = readConfigText(output);
        const value = read.ok && read.read.value;
        expect(value).toEqual({
          ...expected[index],
          ...(current === '' ? {} : { setup: { completedAt: '2026-12-02T10:00:00.000Z' } }),
        });
        expect(ProjectSettingsSchema.safeParse(value).success).toBe(true);
      }
    }
  });

  it('knows an empty text says nothing', () => {
    expect(carriesNothing('{}\n')).toBe(true);
    expect(carriesNothing('# only a comment\n')).toBe(true);
    expect(carriesNothing('a: [unclosed\n')).toBe(true);
    expect(carriesNothing('consent:\n  merge: ask\n')).toBe(false);
  });
});

describe('lineDiff', () => {
  const kinds = (before: string, after: string) => lineDiff(before, after).map(line => `${line.kind}:${line.text}`);

  it('marks added, removed and kept lines in the after file’s order', () => {
    expect(kinds('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual(['same:a', 'del:b', 'add:B', 'same:c', 'add:d']);
  });

  it('reads no file at all as every line added, and no change as all kept', () => {
    expect(kinds('', 'x\ny\n')).toEqual(['add:x', 'add:y']);
    expect(kinds('x\n', 'x\n')).toEqual(['same:x']);
    expect(kinds('x\r\ny', 'x\ny')).toEqual(['same:x', 'same:y']);
  });

  it('reads everything gone as every line removed', () => {
    expect(kinds('x\ny\n', '')).toEqual(['del:x', 'del:y']);
  });

  it('says whether it changes anything, and how much, in a few words', () => {
    expect(changes(lineDiff('a\n', 'a\n'))).toBe(false);
    expect(changes(lineDiff('a\n', 'b\n'))).toBe(true);
    expect(diffSummary(lineDiff('a\n', 'a\n'))).toBe('No change');
    expect(diffSummary(lineDiff('', 'a\n'))).toBe('1 line added');
    expect(diffSummary(lineDiff('a\nb\n', 'a\nc\nd\n'))).toBe('2 lines added, 1 removed');
    expect(diffSummary(lineDiff('a\n', ''))).toBe('1 removed');
  });
});

let counter = 0;
const chipOf = (daemon: string, over: Partial<MachineChip> = {}, archived = false): MachineChip => {
  counter += 1;
  const project: ProjectInfo = ProjectInfoSchema.parse({
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    name: 'site',
    path: '/work/site',
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    ...(archived ? { archivedAt: '2026-09-01T10:00:00.000Z' } : {}),
  });
  return { daemon, machine: daemon, project, reachable: true, lastSeenAt: 1, here: false, ...over };
};

describe('who a copy may go to', () => {
  it('lists every other machine of the row, and none when there is no row', () => {
    const here = chipOf('laptop', { here: true });
    const box = chipOf('box');
    const group: ProjectGroup = { key: 'k', chips: [here, box], primary: here };
    expect(copyTargets(group, 'laptop')).toEqual([box]);
    expect(copyTargets(undefined, 'laptop')).toEqual([]);
  });

  it('takes a copy only on a machine that answers and has not archived the project, and says why not', () => {
    expect(canReceive(chipOf('box'))).toBe(true);
    const away = chipOf('box', { reachable: false });
    expect(canReceive(away)).toBe(false);
    expect(cannotReceiveWhy(away)).toBe('box is not answering');
    const archived = chipOf('box', {}, true);
    expect(canReceive(archived)).toBe(false);
    expect(cannotReceiveWhy(archived)).toBe('box has archived this project');
  });
});
