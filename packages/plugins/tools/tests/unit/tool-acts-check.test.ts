import { describe, expect, test } from 'bun:test';
import type { Grant, ToolCall } from '../../contract/tool-acts/grants.ts';
import { covers } from '../../contract/tool-acts/grants.ts';
import type { RowSettings } from '../../contract/tool-acts/rows.ts';
import {
  type CheckedRun,
  ToolActsCheck,
  type ToolAnswer,
  type ToolQuestion,
} from '../../daemon/lib/tool-acts/check.ts';

const NOW = 1_800_000_000_000;

function world(
  options: {
    settings?: RowSettings;
    answer?: ToolAnswer;
    where?: { cluster: string; namespace?: string } | 'unreadable';
    /** What the person does while the question stands: the rows they set meanwhile. */
    meanwhile?: RowSettings;
    fileBound?: boolean;
    /** The text of the file the second time it is read (after the answer). */
    fileLater?: string;
    /** The install was taken off while the question stood. */
    gone?: boolean;
  } = {},
) {
  let current = options.settings;
  const grants: Grant[] = [];
  const asked: ToolQuestion[] = [];
  let ids = 0;
  const check = new ToolActsCheck({
    settings: () => current,
    present: () => !(options.gone === true && asked.length > 0),
    files: async (_run, names) => {
      const text = asked.length > 0 && options.fileLater !== undefined ? options.fileLater : 'x';
      return names.map(name => ({ name, bound: options.fileBound ?? true, text }));
    },
    kubectlWhere: async () =>
      options.where === 'unreadable'
        ? undefined
        : (options.where ?? { cluster: 'https://prod.example', namespace: 'garden' }),
    grants: {
      take: async (call: ToolCall) => {
        const at = grants.findIndex(g => covers(g, call, NOW));
        if (at === -1) return undefined;
        const grant = grants[at] as Grant;
        if (grant.left !== undefined) grants[at] = { ...grant, left: grant.left - 1 };
        return grant;
      },
      add: async grant => {
        grants.push(grant);
        return true;
      },
    },
    ask: async question => {
      asked.push(question);
      if (options.meanwhile !== undefined) current = options.meanwhile;
      return options.answer ?? { no: 'the person said no' };
    },
    nowMs: () => NOW,
    newId: () => {
      ids += 1;
      return `g${ids}`;
    },
  });
  const run = (program: string, ...args: string[]): CheckedRun => ({
    project: 'p1',
    tool: program,
    install: 'work',
    ferret: 'f1',
    program,
    args,
  });
  return { check, grants, asked, run };
}

describe('the check of a ferret’s command of a tool with a login', () => {
  test('a tool that is not one of the seven runs as it always did, and so does one without a table yet', async () => {
    const w = world();
    expect(await w.check.check(w.run('git', 'push', '--force'))).toBeUndefined();
    expect(await w.check.check(w.run('aws', 's3', 'rm', 's3://x'))).toBeUndefined();
    expect(w.asked).toHaveLength(0);
  });

  test('a look runs without a question; a refused flag refuses; a row that is Off refuses', async () => {
    const w = world();
    expect(await w.check.check(w.run('kubectl', 'get', 'pods'))).toBeUndefined();
    expect(await w.check.check(w.run('kubectl', 'get', 'pods', '--server=https://other'))).toContain('--server');
    const off = world({ settings: { look: 'off' } });
    expect(await off.check.check(off.run('kubectl', 'get', 'pods'))).toContain('turned this off');
    expect(w.asked).toHaveLength(0);
  });

  test('a change asks, with where it acts read by Ferretry; no is the ferret’s sentence', async () => {
    const w = world({ answer: { no: 'No, not now' } });
    expect(await w.check.check(w.run('kubectl', 'scale', 'deploy/pump', '--replicas=3'))).toBe('No, not now');
    expect(w.asked[0]).toMatchObject({ kind: 'change', target: 'https://prod.example/garden', longer: true });
  });

  test('yes once runs it and remembers nothing; yes for longer runs it and the next ones until it ends', async () => {
    const once = world({ answer: { yes: 'once' } });
    expect(await once.check.check(once.run('kubectl', 'scale', 'deploy/pump'))).toBeUndefined();
    expect(once.grants).toEqual([]);

    const more = world({ answer: { yes: 'longer', scope: 'ferret', longer: { times: 3 } } });
    expect(await more.check.check(more.run('kubectl', 'scale', 'deploy/pump'))).toBeUndefined();
    expect(more.grants[0]?.left).toBe(2); // this run took one
    expect(await more.check.check(more.run('kubectl', 'scale', 'deploy/pump'))).toBeUndefined();
    expect(await more.check.check(more.run('kubectl', 'scale', 'deploy/pump'))).toBeUndefined();
    expect(more.asked).toHaveLength(1);
    // the fourth is asked again
    await more.check.check(more.run('kubectl', 'scale', 'deploy/pump'));
    expect(more.asked).toHaveLength(2);
  });

  test('a yes that lasts is not offered, and never given, for keys, deletes, exec, or a target not read', async () => {
    const longer: ToolAnswer = { yes: 'longer', scope: 'project', longer: { times: 10 } };
    for (const args of [
      ['get', 'secret', 'x'],
      ['delete', 'pod', 'x'],
      ['exec', 'x', '--', 'ls'],
      ['apply', '-f', 'a.yaml'],
    ]) {
      const w = world({ answer: longer });
      expect(await w.check.check(w.run('kubectl', ...args))).toBeUndefined();
      expect(w.asked[0]?.longer).toBe(false);
      expect(w.grants).toEqual([]);
    }
    const unread = world({ answer: longer, where: 'unreadable' });
    await unread.check.check(unread.run('kubectl', 'scale', 'deploy/x'));
    expect(unread.asked[0]).toMatchObject({ longer: false, target: undefined });
    expect(unread.grants).toEqual([]);
  });

  test('a yes for one cluster does not cover another', async () => {
    const w = world({ answer: { yes: 'longer', scope: 'ferret', longer: { times: 5 } } });
    await w.check.check(w.run('kubectl', 'scale', 'deploy/pump'));
    const staging = world({ answer: { no: 'no' }, where: { cluster: 'https://staging.example', namespace: 'garden' } });
    staging.grants.push(...w.grants);
    expect(await staging.check.check(staging.run('kubectl', 'scale', 'deploy/pump'))).toBe('no');
  });

  test('the rows are looked at again after the answer: a row turned Off while the question stood wins over the yes', async () => {
    const off: RowSettings = { change: 'off' };
    const w = world({ answer: { yes: 'once' }, meanwhile: off });
    expect(await w.check.check(w.run('kubectl', 'scale', 'deploy/pump'))).toBeString();
    expect(w.asked).toHaveLength(1);
  });

  test('a file the command names is read, shown to the question, and a yes for it is once only', async () => {
    const w = world({ answer: { yes: 'longer', scope: 'project', longer: { times: 5 } } });
    expect(await w.check.check(w.run('kubectl', 'apply', '-f', 'a.yaml'))).toBeUndefined();
    expect(w.asked[0]?.files).toEqual([{ name: 'a.yaml', bound: true, text: 'x' }]);
    expect(w.asked[0]?.longer).toBe(false);
    expect(w.grants).toEqual([]);
    const folder = world({ fileBound: false });
    await folder.check.check(folder.run('kubectl', 'apply', '-k', 'dir'));
    expect(folder.asked[0]?.files).toEqual([{ name: 'dir', bound: false, text: 'x' }]);
  });

  test('a file that changed while the person was asked is another question: nothing runs', async () => {
    const w = world({ answer: { yes: 'once' }, fileLater: 'y' });
    const no = await w.check.check(w.run('kubectl', 'apply', '-f', 'a.yaml'));
    expect(no).toContain('changed while you were asked');
  });

  test('an install taken off while the person was asked runs nothing', async () => {
    const w = world({ answer: { yes: 'once' }, gone: true });
    expect(await w.check.check(w.run('kubectl', 'scale', 'deploy/pump'))).toContain('taken off');
  });

  test('a command with a file still hands the cluster’s address to the question, with no namespace', async () => {
    const w = world({ answer: { yes: 'once' } });
    await w.check.check(w.run('kubectl', 'apply', '-f', 'a.yaml'));
    expect(w.asked[0]).toMatchObject({ target: undefined, cluster: 'https://prod.example' });
  });
});
