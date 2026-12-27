/** The one table of what ferrets may do on GitHub: every command and path has a row, all three places ask it, and `gh api` follows the same rows. */
import { describe, expect, test } from 'bun:test';
import { apiCall, closedRow, GH_ROWS, ghCommands, type GhRow, ghRows, onlyLooks } from '../../contract/index.ts';
import { judgeGh } from '../../daemon/features/gh-run/gh-policy.ts';
import { ghWriteRefusal } from '../../daemon/features/push-check/gh-write.ts';
import { checkGhArgs } from '../../daemon/lib/gh-guard.ts';
import { account, project } from '../support/push-check-world.ts';

const api = (method: string, path: string, ...more: string[]) => ['api', '-X', method, path, ...more];
const at = (method: string, path: string, ...more: string[]) => api(method, `repos/acme/app/${path}`, ...more);

describe('one table', () => {
  test('the policy, the seam and the fence say the same of every command: open, or closed by its row', () => {
    for (const command of ghCommands()) {
      const argv = [...command.split(' '), ...(command === 'pr create' ? ['--head', 'b'] : [])];
      const rows = ghRows(argv) ?? [];
      const closed = closedRow(rows);
      expect(judgeGh(argv).kind, command).toBe(closed === undefined ? 'run' : 'refuse');
      if (closed === undefined) expect(() => checkGhArgs(argv), command).not.toThrow();
      else expect(() => checkGhArgs(argv), command).toThrow(GH_ROWS[closed].name);
      const fenced = ghWriteRefusal(argv, 'acme/app', project, account, [account]);
      if (closed === undefined) expect(fenced, command).toBeUndefined();
      else expect(fenced, command).toContain(GH_ROWS[closed].name);
      // Another project's repository can be read, never written.
      const other = ghWriteRefusal([...argv, '-R', 'acme/other'], 'acme/app', project, account, [account]);
      expect(other === undefined, command).toBe(onlyLooks(rows));
    }
  });

  test('what is open by itself today, by name: nothing that starts at Ask or Off', () => {
    const open = (Object.keys(GH_ROWS) as GhRow[]).filter(row => closedRow([row]) === undefined);
    expect(open).toEqual(['work', 'merge', 'draft', 'branch', 'label', 'read', 'settings', 'variables', 'secrets']);
  });

  test('a command nobody named has no row', () => {
    for (const argv of [
      ['repo', 'edit'],
      ['repo', 'delete', 'o/r'],
      ['repo', 'rename', 'x'],
      ['repo', 'deploy-key', 'add'],
      ['auth', 'token'],
      ['pr', 'revert', '1'],
      ['constructor', 'x'],
      ['pr'],
      [],
    ])
      expect(ghRows(argv), argv.join(' ')).toBeUndefined();
  });

  test('a label or a project put on with an everyday command is a label or a project', () => {
    expect(ghRows(['pr', 'edit', '1', '--add-label', 'bug'])).toEqual(['work', 'label']);
    expect(ghRows(['pr', 'edit', '1', '--remove-label=bug'])).toEqual(['work', 'label']);
    expect(ghRows(['pr', 'create', '-l', 'bug', '-p', 'Board'])).toEqual(['work', 'label', 'project']);
    expect(ghRows(['issue', 'edit', '1', '--add-project=Board'])).toEqual(['work', 'project']);
    expect(ghRows(at('PATCH', 'issues/1', '-f', 'labels[]=bug'))).toEqual(['work', 'label']);
    expect(ghRows(['pr', 'edit', '1', '--title', 'x'])).toEqual(['work']);
  });
});

describe('gh api follows the same rows', () => {
  const rows: readonly (readonly [GhRow, readonly string[]])[] = [
    ['release', at('POST', 'releases')],
    ['release', at('PATCH', 'releases/7')],
    ['release', at('PATCH', 'releases/assets/7')],
    ['delete', at('DELETE', 'releases/7')],
    ['delete', at('DELETE', 'releases/assets/7')],
    ['workflow', at('POST', 'actions/workflows/ci.yml/dispatches')],
    ['workflow', at('PUT', 'actions/workflows/7/disable')],
    ['workflow', at('POST', 'dispatches')],
    ['variable', at('POST', 'actions/variables')],
    ['variable', at('PATCH', 'actions/variables/X')],
    ['delete', at('DELETE', 'actions/variables/X')],
    ['secret', at('PUT', 'actions/secrets/X')],
    ['delete', at('DELETE', 'actions/secrets/X')],
    ['delete', at('DELETE', 'actions/caches/7')],
    ['delete', at('DELETE', 'labels/bug')],
    ['label', at('POST', 'labels')],
    ['label', at('PATCH', 'labels/bug')],
    ['branch', at('PUT', 'pulls/7/update-branch')],
    ['merge', at('PUT', 'pulls/7/merge')],
    ['repository', api('POST', 'user/repos')],
    ['repository', api('POST', '/orgs/acme/repos')],
    ['gist', api('POST', 'gists')],
    ['delete', api('DELETE', 'gists/abc')],
    ['read', at('GET', 'releases')],
    ['read', ['api', 'user/repos']],
    ['read', ['api', 'graphql', '-f', 'query={viewer{login}}']],
  ];
  for (const [row, argv] of rows)
    test(`${argv.slice(1).join(' ')} is "${GH_ROWS[row].name}"`, () => {
      expect(ghRows(argv)).toEqual([row]);
      const said = ghWriteRefusal(argv, 'acme/app', project, account, [account]);
      if (closedRow([row]) === undefined) expect(said).toBeUndefined();
      else expect(said).toContain(`"${GH_ROWS[row].name}" is not open to ferrets`);
    });

  test('a path nobody read, a GraphQL mutation and two endpoints have no row, and are refused', () => {
    for (const argv of [
      at('PATCH', ''),
      api('PATCH', 'repos/acme/app'),
      api('DELETE', 'repos/acme/app'),
      at('POST', 'hooks'),
      at('PUT', 'branches/main/protection'),
      at('POST', 'statuses/abc'),
      at('POST', 'git/refs'),
      at('PUT', 'contents/x'),
      at('PUT', 'labels/bug/x'),
      ['api', 'graphql', '-f', 'query=mutation{x}'],
      ['api', 'a', 'b', '-f', 'x=y'],
      ['api'],
    ]) {
      expect(ghRows(argv), argv.join(' ')).toBeUndefined();
      expect(ghWriteRefusal(argv, 'acme/app', project, account, [account]), argv.join(' ')).toStartWith('Refused:');
    }
  });

  test('the method is gh’s own: POST with a field, else GET; the words of a flag are no endpoint', () => {
    expect(apiCall(['api', '/repos/a/b/issues?x=1', '-f', 'title=x', '-H', 'accept: y'])).toEqual({
      method: 'POST',
      resource: 'repos/a/b/issues',
      fields: ['title=x'],
    });
    expect(apiCall(['api', '--method=patch', 'https://api.github.com/repos/a/b', '--field=x=1', '--input', 'f'])).toEqual({
      method: 'PATCH',
      resource: 'repos/a/b',
      fields: ['x=1'],
    });
    expect(apiCall(['api', 'user', '--header=accept: y'])).toMatchObject({ method: 'GET', fields: [] });
  });
});
