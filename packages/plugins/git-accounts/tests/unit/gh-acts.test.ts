/** The one table of what ferrets may do on GitHub: every command and path has a row, all three places ask it, and `gh api` follows the same rows. */
import { describe, expect, test } from 'bun:test';
import {
  apiCall,
  closedRow,
  GH_ROWS,
  ghCommandNames,
  ghCommands,
  type GhRow,
  ghRows,
  onlyLooks,
  START_RULES,
} from '../../contract/index.ts';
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
      const closed = closedRow(rows, START_RULES);
      expect(judgeGh(argv, START_RULES).kind, command).toBe(closed === undefined ? 'run' : 'refuse');
      if (closed === undefined) expect(() => checkGhArgs(argv, START_RULES, true), command).not.toThrow();
      else expect(() => checkGhArgs(argv, START_RULES, true), command).toThrow(GH_ROWS[closed].name);
      const fenced = ghWriteRefusal(argv, 'acme/app', project, account, [account], START_RULES);
      if (closed === undefined) expect(fenced, command).toBeUndefined();
      else expect(fenced, command).toContain(GH_ROWS[closed].name);
      // Another project's repository can be read, never written.
      const other = ghWriteRefusal([...argv, '-R', 'acme/other'], 'acme/app', project, account, [account], START_RULES);
      expect(other === undefined, command).toBe(onlyLooks(rows));
    }
  });

  test('what is open by itself today, by name: nothing that starts at Ask or Off', () => {
    const open = (Object.keys(GH_ROWS) as GhRow[]).filter(row => closedRow([row], START_RULES) === undefined);
    expect(open).toEqual([
      'work',
      'merge',
      'draft',
      'branch',
      'label',
      'read',
      'lists',
      'settings',
      'variables',
      'secrets',
    ]);
  });

  test('every command stands in one row, once', () => {
    expect(ghCommandNames().toSorted()).toEqual([...new Set(ghCommands())].toSorted());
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
    ['read', at('GET', 'contents/secrets/rules')],
    ['read', ['api', 'repos/acme/secrets']],
    ['read', ['api', 'user/repos']],
    ['release', api('POST', 'REPOS/Acme/App/Releases')],
  ];
  for (const [row, argv] of rows)
    test(`${argv.slice(1).join(' ')} is "${GH_ROWS[row].name}"`, () => {
      expect(ghRows(argv)).toEqual([row]);
      const said = ghWriteRefusal(argv, 'acme/app', project, account, [account], START_RULES);
      if (closedRow([row], START_RULES) === undefined) expect(said).toBeUndefined();
      else expect(said).toContain(`"${GH_ROWS[row].name}" is not open to ferrets`);
    });

  /** A command and the same thing through `gh api`: one row, whichever way it is asked. */
  const twins: readonly (readonly [string, readonly string[]])[] = [
    ['pr create', at('POST', 'pulls')],
    ['pr comment', at('POST', 'issues/7/comments')],
    ['pr review', at('POST', 'pulls/7/reviews')],
    ['pr merge', at('PUT', 'pulls/7/merge')],
    ['pr update-branch', at('PUT', 'pulls/7/update-branch')],
    ['pr lock', at('PUT', 'issues/7/lock')],
    ['issue create', at('POST', 'issues')],
    ['issue unlock', at('DELETE', 'issues/7/lock')],
    ['run rerun', at('POST', 'actions/runs/7/rerun')],
    ['run cancel', at('POST', 'actions/runs/7/cancel')],
    ['workflow run', at('POST', 'actions/workflows/7/dispatches')],
    ['workflow enable', at('PUT', 'actions/workflows/7/enable')],
    ['release create', at('POST', 'releases')],
    ['release edit', at('PATCH', 'releases/7')],
    ['release delete', at('DELETE', 'releases/7')],
    ['release delete-asset', at('DELETE', 'releases/assets/7')],
    ['repo create', api('POST', 'user/repos')],
    ['label create', at('POST', 'labels')],
    ['label edit', at('PATCH', 'labels/bug')],
    ['label delete', at('DELETE', 'labels/bug')],
    ['cache delete', at('DELETE', 'actions/caches')],
    ['variable set', at('PATCH', 'actions/variables/X')],
    ['variable delete', at('DELETE', 'actions/variables/X')],
    ['secret set', at('PUT', 'actions/secrets/X')],
    ['secret delete', at('DELETE', 'actions/secrets/X')],
    ['gist create', api('POST', 'gists')],
    ['gist delete', api('DELETE', 'gists/abc')],
    ['pr list', at('GET', 'pulls')],
    ['release list', at('GET', 'releases')],
    ['repo list', ['api', 'users/acme/repos']],
    ['secret list', at('GET', 'actions/secrets')],
    ['secret list', at('GET', 'environments/live/secrets')],
    ['secret list', ['api', 'orgs/acme/actions/secrets?per_page=9']],
    ['secret list', ['api', 'repositories/12/Actions/Secrets']],
    ['variable list', at('GET', 'actions/variables')],
    ['variable get', at('GET', 'environments/live/variables/X')],
    ['workflow list', at('GET', 'actions/workflows')],
    ['cache list', at('GET', 'actions/caches')],
    ['ruleset list', at('GET', 'rulesets')],
    ['ruleset check', at('GET', 'rules/branches/main')],
    ['ruleset view', at('GET', 'branches/feat/x/protection')],
    ['gist list', ['api', 'gists']],
    ['gist list', ['api', 'users/octo/gists']],
    ['project list', ['api', 'orgs/acme/projects']],
    ['project list', ['api', 'users/octo/projectsV2']],
  ];
  for (const [command, argv] of twins)
    test(`${command} and ${argv.slice(1).join(' ')}`, () =>
      expect(ghRows(argv)).toEqual(ghRows(command.split(' ')) as GhRow[]));

  test('a GraphQL query can ask for anything, so it needs every row that looks', () => {
    for (const path of ['graphql', '/graphql', 'GraphQL']) {
      const rows = ghRows(['api', path, '-f', 'query={viewer{login}}']) ?? [];
      expect(rows).toEqual(['read', 'lists', 'settings', 'variables', 'secrets']);
      expect(onlyLooks(rows)).toBe(true);
    }
  });

  test('a looking row somebody closed is closed for its command, for its gh api twin, and for every GraphQL query', () => {
    const query = ['api', 'graphql', '-f', 'query={viewer{login}}'];
    const looking = ghRows(query) ?? [];
    for (const row of looking) {
      const off = { rows: { [row]: 'off' }, damaged: false } as const;
      const command = ghCommands().find(each => ghRows(each.split(' '))?.[0] === row) as string;
      const pairs = twins.filter(([, argv]) => ghRows(argv)?.[0] === row);
      expect(pairs.length, row).toBeGreaterThan(0);
      expect(judgeGh(command.split(' '), off).kind, row).toBe('refuse');
      for (const argv of [query, ...pairs.map(([, each]) => each)])
        expect(
          ghWriteRefusal(argv, 'acme/app', project, account, [account], off),
          `${row}: ${argv.join(' ')}`,
        ).toContain(`"${GH_ROWS[row].name}" is not open`);
    }
    expect(
      ghWriteRefusal(query, 'acme/app', project, account, [account], { rows: { lists: 'ask' }, damaged: false }),
    ).toContain('is not open');
    // And one somebody opened is open.
    expect(judgeGh(['label', 'delete', 'x'], { rows: { delete: 'on' }, damaged: false }).kind).toBe('run');
  });

  test('a ferret sends plain headers only: another could make a DELETE of a POST', () => {
    const judge = (...more: string[]) =>
      ghWriteRefusal(at('POST', 'issues', ...more), 'acme/app', project, account, [account], START_RULES);
    for (const header of ['Accept: a', 'X-GitHub-Api-Version: 2022-11-28', 'if-none-match: "x"']) {
      expect(judge('-H', header)).toBeUndefined();
      expect(judge(`--header=${header}`)).toBeUndefined();
    }
    for (const header of [
      'Accept: a\nX-HTTP-Method-Override: DELETE',
      'X-HTTP-Method-Override: DELETE',
      'Authorization: x',
      'Accept',
      '',
    ])
      for (const more of [['-H', header], ['--header', header], [`--header=${header}`]])
        expect(judge(...more), more.join(' ')).toContain('sends only the headers');
    expect(ghWriteRefusal(['api', 'user', '-H'], 'acme/app', project, account, [account], START_RULES)).toContain(
      'only the headers',
    );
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
      ['api', '-XDELETE', 'repos/acme/app/issues/comments/1'],
      ['api', 'user', '--verbose'],
      ['api', '--verbose'],
      ['api', 'repos/acme/app/actions/./secrets'],
      ['api', 'repos/acme/app//actions/secrets'],
      ['api', 'repos/acme/app/actions/../actions/secrets'],
      ['api', '//repos/acme/app/actions/secrets'],
      ['api', 'repos/acme/app/actions/secrets/'],
      ['api'],
    ]) {
      expect(ghRows(argv), argv.join(' ')).toBeUndefined();
      expect(ghWriteRefusal(argv, 'acme/app', project, account, [account], START_RULES), argv.join(' ')).toStartWith(
        'Refused:',
      );
    }
  });

  test('the method is gh’s own: POST with a field, else GET; the words of a flag are no endpoint', () => {
    expect(apiCall(['api', '/repos/a/b/issues?x=1', '-f', 'title=x', '-H', 'accept: y'])).toEqual({
      method: 'POST',
      resource: 'repos/a/b/issues',
      fields: ['title=x'],
    });
    expect(
      apiCall(['api', '--method=patch', 'https://api.github.com/repos/a/b', '--field=x=1', '--input', 'f']),
    ).toEqual({
      method: 'PATCH',
      resource: 'repos/a/b',
      fields: ['x=1'],
    });
    expect(apiCall(['api', 'user', '--header=accept: y', '--paginate'])).toMatchObject({ method: 'GET', fields: [] });
  });
});
