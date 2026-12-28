// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the rows are shell commands, and `${name}` is theirs.
import { describe, it } from 'bun:test';
import should from 'should';
import { sedReaches } from '../../../agent/auto/lib/sed-read.ts';
import { MAX_SCRIPT, plainText, readShell, type Step } from '../../../agent/auto/lib/shell-read.ts';

/** The programs a script starts, in order, each with its words; what the shell alone knows is `…`. */
const commandsOf = (script: string): string[] | undefined =>
  readShell(script)
    ?.filter((step): step is Extract<Step, { kind: 'command' }> => step.kind === 'command')
    .map(command => command.words.map(word => plainText(word) ?? '…').join(' '));

const READ: readonly (readonly [string, string, readonly string[]])[] = [
  ['quotes', `a 'b c' "d e" f\\ g $'h\\x41\\u0042\\103\\n\\'' $"i"`, ["a b c d e f g hABC\n' i"]],
  ['lists and pipes', 'a && b || c; d | e |& f & g', ['a', 'b', 'c', 'd', 'e', 'f', 'g']],
  ['a line that goes on', 'a \\\n  b\\\nc # not this\nd', ['a bc', 'd']],
  ['redirects', 'a >x 2>&1 <y >>z 2>- &>w <>v >|u <<<t >&s 3>&-', ['a']],
  ['a heredoc, and what stands behind it', "a <<'E' | b && c\nrm x\nE\nd", ['a', 'b', 'c', 'd']],
  ['two heredocs', 'a <<E <<-F\nx\nE\n\ty\n\tF\nb', ['a', 'b']],
  ['what a heredoc fills in', 'a <<E\nx \\$(no) $(b "c d") `e`\nE', ['b c d', 'e', 'a']],
  ['a heredoc that never ends', 'a <<E\nx', ['a']],
  ['a heredoc with no line behind it', 'a <<E', ['a']],
  ['answers', 'a $(b $(c)) `d \\`e\\`` "$(f)" <(g) >(h)', ['c', 'b …', 'e', 'd …', 'f', 'g', 'h', 'a … … … … …']],
  ['an answer in a default', 'echo ${A:-$(b)} ${#A} ${A/x/\\}y{}} ${@}', ['b', 'echo … … … …']],
  ['sums', 'a $((1 + $(b) * (2))); ((i++)); (( $(c) )); for ((i=0;i<3;i++)); do d; done', ['b', 'a 0', 'c', 'd']],
  [
    'loops',
    'for x in a b\ndo c\ndone; while d; do e; done; until f; do g; done; select y in 1; do h; done',
    ['c', 'd', 'e', 'f', 'g', 'h'],
  ],
  ['a condition', 'if a; then b; elif c; then d; else e; fi', ['a', 'b', 'c', 'd', 'e']],
  ['behind a word that only shapes', '! (a); if (b); then { c; }; fi; if ((1)); then d; fi', ['a', 'b', 'c', 'd']],
  ['cases', 'case $x in\n a|"b c") d | e;; (f) g &\n ;& *) h &> i; j\n esac; k', ['d', 'e', 'g', 'h', 'j', 'k']],
  ['a case whose word stands alone on its line', 'case x\nin a) b;; esac', ['b']],
  ['a test', '[[ a =~ ^(b|c)$ && d < e ]] && f; [ g ] || h', ['[[ a =~ ^ b c $ d e ]]', 'f', '[ g ]', 'h']],
  ['functions', 'a() { b; }; function c { d; }; function e() { f; }', ['b', 'd', 'f']],
  ['assignments', 'A=1 B="2 3" c; D=(x $(y) \n z); E[1]+=2; F= g', ['c', 'y', '', '', 'g']],
  ['a pattern in brackets', 'ls !(a|b) *.ts [ab]', ['ls … … …']],
  ['money that is no variable', 'a $ "$" $%', ['a $ $ $%']],
  ['an output of both kinds', '&>x a; b &>>c', ['a', 'b']],
];

const UNREADABLE: readonly string[] = [
  'a "',
  "a '",
  "a $'x",
  'a `b',
  'a $(b',
  'a ${b',
  'a )',
  'a (b)',
  'a >',
  'a >\n',
  'a <<$X',
  '1<(a)',
  '((1)',
  '((a); (b))',
  '>x if a',
  'for $x in a; do b; done',
  'for x in a & b; do c; done',
  'case x of a) b;; esac',
  'case x in',
  'case x in a',
  'case x in a) b',
  'case x in a) b;; ) c',
  'A=(x',
  'a\0b',
];

describe('a shell command, read into the commands it would run', () => {
  for (const [name, script, commands] of READ) it(name, () => void should(commandsOf(script)).eql([...commands]));

  it('says what is piped, what a heredoc holds and where a subshell begins', () => {
    const steps = readShell('a <<E | (b)\nhello\nE\n') ?? [];
    should(steps.map(step => step.kind)).eql(['command', 'open', 'command', 'close']);
    should(steps[0]).match({ heredoc: 'hello', piped: false });
    should(readShell('a | b')?.at(1)).match({ piped: true });
    should(readShell('for x in a b; do c; done')?.at(0)).match({ kind: 'loop', name: 'x' });
  });

  for (const script of UNREADABLE)
    it(`leaves unread: ${JSON.stringify(script).slice(0, 60)}`, () => void should(readShell(script)).equal(undefined));

  it('leaves a text unread that is longer than it looks at, or nested too deep', () => {
    should(readShell(`echo ${'a'.repeat(MAX_SCRIPT)}`)).equal(undefined);
    let nested = 'a';
    for (let depth = 0; depth < 10; depth += 1) nested = `echo <<E\n$(${nested})\nE\n`;
    should(readShell(nested)).equal(undefined);
  });
});

describe('a sed script', () => {
  for (const script of [
    's/a/b/g',
    '1,20p',
    '/a\\/b/,$d',
    '\\,a,d; $!N',
    's#a/w b#e#2I;y/abc/def/',
    'a\\\ntext e\\\nmore w x\np',
    ':top;/x/b top;tend}',
    '# e\nr a.txt',
    '/x/{n;s/a/\\/e/;}',
  ])
    it(`stays in its text: ${JSON.stringify(script)}`, () => void should(sedReaches(script)).equal(false));

  for (const script of [
    'e',
    '1e ls',
    's/a/b/e',
    's/a/b/gw x',
    'w /etc/x',
    '$W x',
    's/a',
    's',
    'y/a',
    '/a',
    '\\,a',
    'u',
  ])
    it(`reaches out, or cannot be told: ${script}`, () => void should(sedReaches(script)).equal(true));
});
