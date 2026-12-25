import { describe, it } from 'bun:test';
import should from 'should';
import type { Task } from '../../../contract/index.ts';
import type { ChangedFile, RealChange } from '../../../daemon/lib/work/real-change.ts';
import {
  asMake,
  backToSpec,
  isTinyAsk,
  judged,
  notTinyWords,
  newestOf,
  saysNotMine,
  sizeWords,
  unclearWords,
  uncommittedWords,
} from '../../../daemon/lib/work/tiny-change.ts';
import {
  isTestPath,
  neverTinyKind,
  neverTinyLine,
  speaksInLines,
  TINY_JOB,
  TINY_LINE_LENGTH,
  TINY_LINES,
} from '../../../daemon/lib/work/tiny-limits.ts';
import { AGENT_ASK, boardTask, NOW } from '../../support/board.ts';
import { triage } from './fixtures.ts';

const file = (path: string, lines = 1, from?: string): ChangedFile => ({
  path,
  lines,
  ...(from === undefined ? {} : { from }),
});
const change = (
  files: readonly ChangedFile[],
  over: Partial<Extract<RealChange, { kind: 'read' }>> = {},
): RealChange => ({
  kind: 'read',
  commits: files.length === 0 ? [] : ['a'.repeat(40)],
  files,
  uncommitted: [],
  others: [],
  ...over,
});
/** His own ask, triaged tiny: at work with the quick mark. */
const tiny = (over: Partial<Task> = {}, kind: 'make' | 'act' | 'find-out' = 'make'): Task =>
  boardTask({
    id: 'F1' as never,
    work: { kind, stage: 'work', triage: { ...triage({ kind, size: 'tiny' }), quick: true } },
    history: [{ type: 'triaged', at: NOW, by: { kind: 'ferret', ferret: 'lead' } } as never],
    ...over,
  });
const verdict = (files: readonly ChangedFile[], task = tiny()) => judged(task, change(files), false).kind;

describe('what is still tiny', () => {
  it('should take up to ten lines in two files, tests left out', () => {
    should(verdict([file('src/a.ts', TINY_LINES)])).equal('tiny');
    should(verdict([file('src/a.ts', TINY_LINES + 1)])).equal('not-tiny');
    should(verdict([file('a.ts'), file('b.ts')])).equal('tiny');
    should(verdict([file('a.ts'), file('b.ts'), file('c.ts')])).equal('not-tiny');
    should(verdict([file('a.ts', 8), file('tests/a.test.ts', 300)])).equal('tiny');
    should(sizeWords([file('tests/a.test.ts', 9)])).equal('only tests, 9 lines in 1 test file');
    should(sizeWords([file('a.ts', 8), file('tests/a.test.ts', 300)])).equal(
      '8 lines in 1 file, and 300 lines in 1 test file',
    );
    should(sizeWords([file('logo.png', 0)])).equal('1 file with no lines to count');
    should(sizeWords([{ ...file('tests/a.test.ts', 500), removed: 480 }])).equal(
      'only tests, 500 lines in 1 test file (480 of them taken away)',
    );
  });

  it('should never take what runs on his computer or steers every ferret, in tests and prose too', () => {
    for (const path of [
      ...[
        'package.json',
        'web/package.json',
        '.npmrc',
        'requirements.txt',
        'requirements-dev.txt',
        'bun.lock',
        'go.mod',
      ],
      ...['Makefile', 'flake.nix', 'flake.lock', '.envrc', '.husky/pre-commit', 'install.sh', 'tests/run.sh'],
      ...[
        '.github/actions/x/action.yml',
        '.github/CODEOWNERS',
        '.gitmodules',
        '.vscode/tasks.json',
        'build.gradle.kts',
      ],
      ...['.mcp.json', '.claude/settings.json', 'CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'tests/AGENTS.md'],
      ...['.claude/skills/x/SKILL.md', 'skills/x/SKILL.md', '.cursor/rules/a.mdc'],
    ]) {
      const held = judged(tiny(), change([file(path, 1)]), false);
      should(held).containDeep({ kind: 'not-tiny', tag: 'security' }, path);
      should(JSON.stringify(held)).containEql(`what runs on your computer or tells ferrets what to do (${path})`);
    }
    for (const line of [
      'eval(text)',
      'spawn("ls")',
      "import { exec } from 'child_process';",
      'exec(command)',
      'rm -rf build',
    ])
      should(neverTinyLine(line)?.kind.say).startWith('what runs on your computer', line);
    for (const line of [
      'el.innerHTML = text;',
      'if (user.isAdmin) {',
      'requests.get(url, verify=False)',
      'const access_key = 1',
    ])
      should(neverTinyLine(line)?.kind.say).equal('sign-in or access', line);
    should(neverTinyLine('const found = PATTERN.exec(text);')).be.undefined();
  });

  it('should never take what nobody can read: no text and no picture, another repository, a very long line', () => {
    const why = (files: readonly ChangedFile[], said: readonly string[] = []) => {
      const held = judged(tiny(), change(files, { said }), false);
      return held.kind === 'not-tiny' ? held.why : held.kind;
    };
    for (const path of ['lib/native.so', 'app.jar', 'x.wasm', 'tests/tool.exe'])
      should(why([{ ...file(path, 0), unread: 'binary' }])).containEql(`nobody can read what changed in ${path}`);
    should(why([{ ...file('img/logo.png', 0), unread: 'binary' }])).equal('tiny');
    should(why([{ ...file('vendor/kit', 2), unread: 'repository' }])).containEql('another repository (vendor/kit)');
    should(why([file('dist/app.js', 1)], ['x'.repeat(TINY_LINE_LENGTH + 1)])).containEql('501 characters long');
    should(why([file('dist/app.js', 1)], ['x'.repeat(TINY_LINE_LENGTH)])).equal('tiny');
  });

  it('should never take a file for sign-in, money, stored data or the deploy, whatever its size', () => {
    const kinds = {
      security: [
        ...['src/login.js', 'src/signIn.ts', 'src/sign-in/form.ts', '.env', 'lib/userTokens.ts'],
        ...[
          'authentication/index.ts',
          'src/authorization.ts',
          'src/authorize.ts',
          'src/session.ts',
          'jwt.ts',
          'sso.ts',
        ],
        ...['src/JWTAuth.ts', 'src/userSSOLogin.ts', 'src/OAuthClient.ts', 'certs/site.pem', 'src/user_roles.py'],
      ],
      money: ['src/billing/total.ts', 'web/pricing.tsx', 'src/stripe.ts', 'lib/payPal.ts', 'src/payouts.ts'],
      data: [
        ...['db/migrations/004.ts', 'schema.prisma', 'x/init.sql', 'src/database.ts', 'src/store.js'],
        ...['src/localStorage.ts', 'app.sqlite3'],
      ],
      prod: [
        ...['.github/workflows/ci.yaml', 'Dockerfile', 'infra/main.tf', 'helm/values.yaml', 'docker-compose.yml'],
        ...['compose.yaml', '.gitlab-ci.yml', 'wrangler.toml', 'vercel.json', 'netlify.toml', 'fly.toml'],
      ],
    };
    for (const [tag, paths] of Object.entries(kinds))
      for (const path of paths) should(neverTinyKind(path)?.tag).equal(tag, path);
    should(judged(tiny(), change([file('src/login.js', 1)]), false)).containDeep({
      kind: 'not-tiny',
      why: 'it touches sign-in or access (src/login.js)',
      tag: 'security',
    });
    // Moving such a file away touches it too.
    should(verdict([file('src/other.ts', 0, 'src/login.ts')])).equal('not-tiny');
  });

  it('should see it in the changed lines too, where the file has a harmless name, and never repeat the line', () => {
    const lines = {
      security: [
        '  if (user.password === given) {',
        'function checkLogin(user) {',
        "res.cookie('sid', id)",
        'const apiKey = read();',
        'const SESSION_DAYS = 30;',
        'if (!user.isLoggedIn) return;',
        'logout();',
        'send("unauthorized")',
      ],
      money: ['await refund(order);', 'new Stripe(key)'],
      data: [
        "localStorage.setItem('tasks', all)",
        'db.run("INSERT INTO tasks VALUES (?)")',
        'update tasks set done = 1',
        'fs.writeFileSync(file, all)',
      ],
    };
    for (const [tag, all] of Object.entries(lines))
      for (const line of all) should(neverTinyLine(line)?.kind.tag).equal(tag, line);
    const held = judged(tiny(), change([file('src/app.js', 1)], { said: ["const password = 'hunter2';"] }), false);
    should(held).containDeep({
      kind: 'not-tiny',
      why: 'it touches sign-in or access (a changed line speaks of "password")',
      tag: 'security',
    });
    should(JSON.stringify(held)).not.containEql('hunter2');
  });

  it('should leave the lines of an ordinary small change alone', () => {
    for (const line of [
      "return days === 1 ? '1 day ago' : days + ' days ago';",
      'const MAX = 60;',
      "  title: 'Settings',",
      'export function slugify(text) {',
      '  const store = useStore();',
      'button { color: red }',
      '  const updated = list.set(key, value);',
    ])
      should(neverTinyLine(line)).be.undefined();
    should(verdict([file('src/ago.js', 2)])).equal('tiny');
    should(['src/ago.js', 'tests/ago.test.js', 'look.css', 'README.md'].filter(path => speaksInLines(path))).deepEqual([
      'src/ago.js',
    ]);
  });

  it('should leave names that only look like one alone', () => {
    for (const path of [
      'src/author.ts',
      'styles/design-tokens.css',
      'img/login.svg',
      'src/surprise.ts',
      'docs/badge.md',
      'docs/login.md',
      'src/restore.ts',
      'src/slugify.js',
      'data/plants.json',
    ])
      should(neverTinyKind(path)).be.undefined();
    should([isTestPath('src/latest.ts'), isTestPath('a/tests/b.ts'), isTestPath('b.spec.ts')]).deepEqual([
      false,
      true,
      true,
    ]);
  });
});

describe('what the change makes of the task', () => {
  it('should note a small job and review it only when the one switch says so', () => {
    should(TINY_JOB).equal('note');
    const small = change([file('src/a.ts', 2)]);
    should(judged(tiny(), small, false, 'note').kind).equal('tiny');
    should(judged(tiny(), small, false, 'review')).containDeep({
      kind: 'not-tiny',
      why: 'a small change is reviewed here like every other',
    });
  });

  it('should ask where the work is only for a task that makes something, and whose the rest is', () => {
    should(judged(tiny({}, 'act'), change([]), true).kind).equal('unseen');
    should(judged(tiny({}, 'find-out'), change([]), true).kind).equal('nothing');
    should(judged(tiny({}, 'act'), change([], { commits: ['a'.repeat(40)] }), true).kind).equal('nothing');
    // Made and taken back: nothing stands, and its ferret says so.
    should(judged(tiny(), change([], { commits: ['a'.repeat(40)] }), true).kind).equal('unseen');
    for (const rest of [{ uncommitted: ['b.ts'] }, { others: ['b'.repeat(40)] }])
      should(judged(tiny(), change([file('a.ts')], rest), false)).containDeep({ kind: 'tiny', unclear: true });
    should(judged(tiny(), change([file('a.ts')]), false)).containDeep({ unclear: false });
    should([newestOf(change([file('a.ts')])), newestOf(change([])), newestOf({ kind: 'later', why: 'x' })]).deepEqual([
      'aaaaaaaaaa',
      'none',
      'none',
    ]);
    // Work made beside the linked commit is new work: the owner is asked about it anew.
    should(newestOf(change([file('a.ts')], { others: ['b'.repeat(40), 'c'.repeat(40)] }))).equal(
      'aaaaaaaaaacccccccccc',
    );
  });

  it('should ask for a commit only where something was to be made, and never for a look-up', () => {
    const dirty = change([], { uncommitted: ['src/a.ts'] });
    should(judged(tiny(), dirty, false)).deepEqual({ kind: 'uncommitted', files: ['src/a.ts'] });
    should(judged(tiny({}, 'act'), dirty, false).kind).equal('uncommitted');
    should(judged(tiny({}, 'find-out'), dirty, false).kind).equal('nothing');
    // A make task never ends on the bare word that it is done; an act that changed nothing does.
    should(judged(tiny(), change([]), false).kind).equal('unseen');
    should(judged(tiny({}, 'act'), change([]), false).kind).equal('nothing');
  });

  it('should not guess where git cannot say: no git is unknown, no log is not tiny, no edit is nothing', () => {
    const none = { kind: 'unread', lacks: 'git', why: 'no git' } as const;
    should(judged(tiny(), none, true).kind).equal('unknown');
    should(judged(tiny(), none, false).kind).equal('nothing');
    should(judged(tiny(), { kind: 'unread', lacks: 'log', why: 'no log' }, true).kind).equal('not-tiny');
    should(judged(tiny(), { kind: 'later', why: 'slow' }, true).kind).equal('later');
  });

  it('should judge only the owner’s own triaged ask, never a helper’s task or one started without triage', () => {
    should(isTinyAsk(tiny())).be.true();
    should(isTinyAsk(tiny({ history: [] }))).be.false();
    should(isTinyAsk(tiny({ ask: AGENT_ASK, askedBy: 'agent' }))).be.false();
    should(isTinyAsk(tiny({ parent: { id: 'F9' } as never }))).be.false();
    should(isTinyAsk(boardTask({ work: { kind: 'make', stage: 'work', triage: triage() } }))).be.false();
  });

  it('should send it back to its spec as a small task, with the kind of file as its risk', () => {
    const moved = backToSpec(tiny({}, 'act'), 'not tiny', NOW, 'security');
    if (!moved.ok) throw new Error(moved.error.message);
    should(moved.value).containDeep({ from: 'work', to: 'spec', reason: 'not tiny' });
    should(moved.value.work.kind).equal('make');
    should(moved.value.work.triage).containDeep({ size: 'small', risk: { level: 'medium', tags: ['security'] } });
    should(moved.value.work.triage?.quick).be.undefined();
    should(asMake(tiny({}, 'act').work).triage?.kind).equal('make');
  });
});

describe('what the ferret reads', () => {
  it('should never ask it to commit edits that may be the owner’s, and give a way out', () => {
    const words = uncommittedWords(tiny(), ['src/a.ts', 'notes.md']);
    should(words).containEql(
      '2 files changed in this folder since the task began and are not committed (src/a.ts, notes.md)',
    );
    should(words).containEql('Commit the ones YOU changed, by name');
    should(words).containEql('they may be the owner’s'.replace('’', "'"));
    should(words).containEql('fy task stage F1 built --reason "not mine"');
    should(words).containEql('fy task link F1 --commit <sha>');
    should([saysNotMine('Not mine, the owner did it'), saysNotMine('done'), saysNotMine(undefined)]).deepEqual([
      true,
      false,
      false,
    ]);
  });

  it('should ask whose the rest is, by name, and leave the owner’s alone', () => {
    const both = change([file('a.ts', 3)], { uncommitted: ['notes.md'], others: ['b'.repeat(40)] });
    if (both.kind !== 'read') throw new Error('it is read');
    const words = unclearWords(tiny(), both);
    should(words).containEql('(not committed: notes.md; commits not linked to it: bbbbbbbbbb)');
    should(words).containEql('leave the others');
    should(words).containEql('--reason "not mine"');
  });

  it('should fill the revert in only with linked commits, and never a reset', () => {
    const linked = { ...tiny(), links: { ...tiny().links, commits: ['a'.repeat(40), 'b'.repeat(40)] } } as Task;
    const words = notTinyWords(linked, 'it changed 20 lines', ['a'.repeat(40), 'b'.repeat(40)], {
      text: '1. write the plan',
      rounds: true,
    });
    should(words).containEql('git revert --no-edit bbbbbbbbbb aaaaaaaaaa');
    should(words).containEql('git revert --abort');
    should(words).containEql('Never reset');
    should(words).containEql('1. write the plan');
    // Not linked: one of them may be the owner's, and a command is pasted.
    const loose = notTinyWords(tiny(), 'x', ['a'.repeat(40), 'c'.repeat(40)], { text: 'x', rounds: true });
    should(loose).containEql('newest first: cccccccccc aaaaaaaaaa. Take back only the ones YOU made');
    should(loose).containEql('git revert --no-edit <yours>');
    should(loose).not.containEql('--no-edit cc');
    should(notTinyWords(tiny(), 'x', ['a'.repeat(40)], { text: 'x', rounds: false })).not.containEql('git revert');
  });
});
