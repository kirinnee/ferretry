import { describe, it } from 'bun:test';
import should from 'should';
import { lineNeverSmall, pathNeverSmall, speaksOfMoney } from '../../../daemon/lib/work/never-small.ts';

describe('which words mean sign-in, money, stored data or going live', () => {
  it('should know the files by the words of their path', () => {
    const paths = [
      ...['src/login.js', 'src/signIn.ts', 'src/sign-in/form.ts', '.env', 'lib/userTokens.ts', 'src/authorize.ts'],
      ...['src/JWTAuth.ts', 'src/userSSOLogin.ts', 'src/OAuthClient.ts', 'certs/site.pem', 'src/user_roles.py'],
      ...['src/billing/total.ts', 'web/pricing.tsx', 'src/stripe.ts', 'lib/payPal.ts', 'src/payouts.ts'],
      ...[
        'db/migrations/004.ts',
        'schema.prisma',
        'x/init.sql',
        'src/database.ts',
        'src/localStorage.ts',
        'app.sqlite3',
      ],
      ...[
        '.github/workflows/ci.yaml',
        'Dockerfile',
        'infra/main.tf',
        'helm/values.yaml',
        'docker-compose.yml',
        'fly.toml',
      ],
    ];
    for (const path of paths) should(pathNeverSmall(path)).be.true(path);
  });

  it('should know what runs on his computer or steers every ferret, in tests and prose too', () => {
    const paths = [
      ...['package.json', 'web/package.json', '.npmrc', 'requirements-dev.txt', 'bun.lock', 'flake.lock', 'go.mod'],
      ...['Makefile', 'flake.nix', '.envrc', '.husky/pre-commit', 'install.sh', 'tests/run.sh', '.vscode/tasks.json'],
      ...[
        '.mcp.json',
        '.claude/settings.json',
        'CLAUDE.md',
        'tests/AGENTS.md',
        'skills/x/SKILL.md',
        '.cursor/rules/a.mdc',
      ],
    ];
    for (const path of paths) should(pathNeverSmall(path)).be.true(path);
  });

  it('should leave names that only look like one alone', () => {
    const paths = [
      ...['src/author.ts', 'styles/design-tokens.css', 'img/login.svg', 'src/surprise.ts', 'docs/login.md'],
      ...['src/restore.ts', 'src/slugify.js', 'data/plants.json', 'tests/login.test.ts', 'src/login.spec.ts'],
    ];
    for (const path of paths) should(pathNeverSmall(path)).be.false(path);
  });

  it('should know a line that speaks of one, and leave an ordinary one alone', () => {
    const lines = [
      ...['if (user.password === given) {', 'function checkLogin(user) {', 'const apiKey = read();', 'logout();'],
      ...['el.innerHTML = text;', 'if (user.isAdmin) {', 'requests.get(url, verify=False)'],
      ...[
        'await refund(order);',
        'new Stripe(key)',
        "localStorage.setItem('tasks', all)",
        'fs.writeFileSync(file, all)',
      ],
      ...['db.run("INSERT INTO tasks VALUES (?)")', 'update tasks set done = 1'],
      ...['eval(text)', 'spawn("ls")', 'exec(command)', 'rm -rf build'],
    ];
    for (const line of lines) should(lineNeverSmall(line)).be.true(line);
    const ordinary = [
      ...["return days === 1 ? '1 day ago' : days + ' days ago';", 'const MAX = 60;', "  title: 'Settings',"],
      ...['export function slugify(text) {', '  const store = useStore();', '  const updated = list.set(key, value);'],
      'const found = PATTERN.exec(text);',
    ];
    for (const line of ordinary) should(lineNeverSmall(line)).be.false(line);
  });

  it('should find money in a line of a plan: an amount or a word for it, never the cost of a look-up or what a code span says', () => {
    for (const line of [
      'It is 5 dollars a month.',
      'It costs 5 a month.',
      'A price per seat.',
      'We send an invoice.',
      'We pay per seat.',
      'The fee is 3 percent.',
      'It needs a paid plan.',
      'A monthly subscription, and cancel the subscription in one click.',
      '€ 7',
    ])
      should(speaksOfMoney(line)).be.true(line);
    for (const line of [
      'The cost of a lookup is one read.',
      'Each token is read once.',
      'The shell gets `$1`.',
      'Each subscription gets one event.',
      'It costs 2 more lines of code.',
      'The build costs 3 minutes.',
      'The method is in charge of the list.',
      'We pay attention to the order.',
    ])
      should(speaksOfMoney(line)).be.false(line);
  });

  it('should read a line of 64 KB at once, whatever is in it', () => {
    const size = 65_536;
    const shapes = [
      '1',
      '1.',
      '1 ',
      ' ',
      '`',
      '` a',
      'cost ',
      'costs about ',
      '$ ',
      'pric ',
      'cancel ',
      'in charg ',
      'a',
    ];
    const started = process.hrtime.bigint();
    for (const shape of shapes) should(speaksOfMoney(shape.repeat(size / shape.length))).be.false(shape);
    // 13 lines take about 20 ms; a pattern that runs away takes seconds for one.
    should(Number(process.hrtime.bigint() - started) / 1e6).be.below(2_000);
  });
});
