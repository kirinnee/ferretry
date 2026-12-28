import { describe, expect, it } from 'bun:test';
import { sinceThen, turnCameTo } from '../../../daemon/lib/board/reading-turn.ts';
import type { TranscriptEvent } from '../../../daemon/lib/board/index.ts';

const AT = '2026-09-01T10:00:00.000Z';
const said = (text: string): TranscriptEvent => ({ kind: 'message', role: 'assistant', text });
const call = (name: string, input: Record<string, string | string[]>): TranscriptEvent => ({
  kind: 'tool-call',
  role: 'assistant',
  call: { id: `${name}-1`, name, input },
});
const bash = (command: string): TranscriptEvent => call('Bash', { command });
const cameTo = (...events: TranscriptEvent[]) =>
  turnCameTo({ opener: 'On which day do we get new fruit?', startedAt: AT, events });
const ANSWER = said('On Tuesdays.');

describe('a turn that only read', () => {
  it.each([
    'ls -la docs',
    'cat docs/fruit.md',
    'head -20 "docs/our fruit.md"',
    "rg -n 'fruit|apples' docs",
    'grep -r fruit docs | head -5 | wc -l',
    'find docs -name "*.md"',
    'git log --oneline',
    'git show HEAD:docs/fruit.md',
    'ls docs 2>/dev/null',
    'fy task show F12 --yaml',
    'fy topic ls',
    'fy agenda add --file /tmp/item.yaml',
    '/bin/zsh -lc "rg -n fruit docs"',
    'fy agenda all; echo ---; fy task show F1 --yaml; echo ---; fy topic ls; git ls-files | head -100',
    'cd docs && ls -la',
    'ls docs\ncat docs/fruit.md\n',
    'ls docs;',
    'ls docs || ls doc',
    "# what's there\nls docs # let's see\ncat docs/fruit.md # that's it",
    'ls docs; # done',
    'fy agenda all',
    'fy agenda guide',
    'fy agenda show A1 --yaml',
    'fy agenda done A1 --result "It is on Tuesdays."',
    "sed -n '1,80p' docs/fruit.md",
  ])('should count `%s` as reading', command => {
    expect(cameTo(bash(command), ANSWER)).toBe('answered');
  });

  it('should count the read, search and web tools, and an answer with no tool at all', () => {
    expect(cameTo(ANSWER)).toBe('answered');
    expect(cameTo(call('Read', { file_path: '/a' }), call('Grep', { pattern: 'x' }), ANSWER)).toBe('answered');
    expect(cameTo(call('WebSearch', { query: 'fruit' }), ANSWER)).toBe('answered');
  });

  it('should count the text of its own small item, written to a temporary file', () => {
    const add = bash('fy agenda add --file /tmp/item.yaml');
    expect(cameTo(call('Write', { file_path: '/tmp/item.yaml' }), add, ANSWER)).toBe('answered');
    expect(
      cameTo(bash("cat > /tmp/item.yaml <<'EOF'\ntitle: Fruit; day\nEOF\nfy agenda add --file /tmp/item.yaml"), ANSWER),
    ).toBe('answered');
  });

  const TEXT = "type: got-it\ntitle: It's on Tuesdays; $5 `a`\nrm -rf docs";
  it.each([
    `fy agenda add --file - <<'E'\n${TEXT}\nE`,
    `fy agenda put A1 --file - <<'ITEM'\n${TEXT}\nITEM\nfy agenda all`,
    `f=/tmp/a/item.yaml\ncat > $f <<'E'\n${TEXT}\nE\nfy agenda add --file $f; fy agenda all`,
    `f="/tmp/a/item.yaml"; cat > "\${f}" <<"E"\n${TEXT}\nE\nfy agenda add --file "$f"`,
    `cd /tmp/a/pad && cat > a.yaml <<'E'\n${TEXT}\nE\nfy agenda add --file a.yaml`,
    `cat > /tmp/a.yaml <<'E'\n${TEXT}\nE\ncat > /tmp/b.yaml <<'E'\n${TEXT}\nE\nfy agenda add --file /tmp/a.yaml && fy agenda add --file=/tmp/b.yaml`,
  ])('should count its own item, however the text comes to it: %s', command => {
    expect(cameTo(bash(command), ANSWER)).toBe('answered');
  });

  it.each([
    `fy agenda add --file - <<E\n${TEXT}\nE`,
    `fy agenda add --file - <<'E'\n${TEXT}\nE\nrm docs/fruit.md`,
    `fy agenda add --file - <<'E'\nE\nrm a\nE`,
    `fy agenda add --file - <<'E' && ./build.sh\na\nE`,
    `f=/etc/x\ncat > $f <<'E'\na\nE\nfy agenda add --file $f`,
    `f=$HOME/x\ncat > $f <<'E'\na\nE\nfy agenda add --file $f`,
    `f=/tmp/../etc/x\ncat > $f <<'E'\na\nE\nfy agenda add --file $f`,
    `f=/tmp/x; f=/tmp/y; cat > $f <<'E'\na\nE\nfy agenda add --file $f`,
    'f=/tmp/x fy new list',
    `f=/tmp/x\ncat > $f <<'E' && ./build.sh\na\nE\nfy agenda add --file $f`,
    `cat > /tmp/a.sh <<'E'\nfy agenda add --file /tmp/a.sh\nrm a\nE`,
    `f=/tmp/x; f=/etc/x; cat > $f <<'E'\na\nE\nfy agenda add --file $f`,
    `cd /tmp/x && cat > ../../y <<'E'\na\nE\nfy agenda add --file ../../y`,
    `cat > y <<'E'\na\nE\ncd /tmp/x && fy agenda add --file y`,
    `cd /tmp/x && cd && cat > y <<'E'\na\nE\nfy agenda add --file y`,
    `cd /tmp/x && cd /work && cat > y <<'E'\na\nE\nfy agenda add --file y`,
    `cat > y <<'E'\na\nE\nfy agenda add --file y`,
    `cat > /tmp/a.sh <<'E'\nrm a\nE\nsh /tmp/a.sh`,
    `cat > /tmp/a.sh <<'E'\nrm a\nE\nfy agenda all`,
  ])('should count as work what is not surely that text: %s', command => {
    expect(cameTo(bash(command), ANSWER)).toBe('worked');
  });

  it('should know the file again by its name when the item is made in a later command', () => {
    const written = bash("cd /tmp/a/pad && cat > a.yaml <<'E'\ntype: got-it\nE");
    expect(cameTo(written, bash('fy agenda add --file a.yaml'), ANSWER)).toBe('answered');
    expect(cameTo(written, bash('fy agenda add --file b.yaml'), ANSWER)).toBe('worked');
  });

  it('should count the same item written anew for a second question, as the instructions say it', () => {
    const file = '/tmp/claude-1000/item-A1.yaml';
    const steps = [
      bash(`fy agenda show A1 --yaml > ${file}`),
      call('Read', { file_path: file }),
      call('Edit', { file_path: file, old_string: 'a', new_string: 'b' }),
    ];
    const put = bash(`fy agenda put A1 --file ${file}`);
    expect(cameTo(...steps, put, ANSWER)).toBe('answered');
    // Nothing takes the file: then it is a change like any other.
    expect(cameTo(...steps, ANSWER)).toBe('worked');
  });

  it('should say when nothing was answered after the last tool', () => {
    expect(cameTo()).toBe('silent');
    expect(cameTo(said('I look it up.'), bash('ls docs'))).toBe('silent');
  });
});

describe('a turn that did something, or that nobody can judge', () => {
  it.each([
    'rm docs/fruit.md',
    'ls docs; rm docs/fruit.md',
    'ls docs && rm docs/fruit.md',
    'ls docs\nrm docs/fruit.md',
    'fy agenda all; echo ---; fy task drop F1',
    'ls docs & rm docs/fruit.md',
    'ls && fy new list',
    'cd docs; ./run.sh',
    "ls # let's build\n./build.sh\n# that's it",
    'ls docs && # and\n./build.sh',
    '# ls',
    'fy agenda show A1 --yaml > /tmp/other.yaml',
    'fy agenda show A1 --yaml > docs/fruit.md',
    'ls docs || rm docs/fruit.md',
    'echo a > docs/fruit.md',
    ';; ls',
    'ls docs |',
    "sed -i '1,80p' docs/fruit.md",
    "sed -n '1,80p' -i docs/fruit.md",
    "sed -n 'w out' docs/fruit.md",
    'cat a > b',
    'cat a | tee b',
    'cat a | sh',
    'cat $(rm a)',
    'cat `rm a`',
    'rg --pre ./run fruit',
    'find . -name x -delete',
    'find . -exec rm {} +',
    'find . -ok rm {} +',
    'find . -fprint out',
    'find . -fls out',
    'git push',
    'git -c alias.log=!rm log',
    'git diff --output=x',
    'FOO=1 ls',
    'curl -X POST https://example.test/send',
    'systemctl restart printer',
    'fy task drop F12',
    'fy new "do it"',
    'fy new list',
    'fy start show',
    'fy send search',
    '/bin/zsh -lc "ls; rm a"',
    '',
  ])('should count `%s` as work', command => {
    expect(cameTo(bash(command), ANSWER)).toBe('worked');
  });

  it('should count every other tool, a file outside the item, and a turn whose beginning is not known', () => {
    expect(cameTo(call('Edit', { file_path: '/a' }), ANSWER)).toBe('worked');
    expect(cameTo(call('mcp__mail__send', { to: 'pebble' }), ANSWER)).toBe('worked');
    expect(cameTo(call('Write', { file_path: '/tmp/item.yaml' }), ANSWER)).toBe('worked');
    expect(cameTo(call('Write', { file_path: '/work/a.ts' }), bash('fy agenda add --file /work/a.ts'), ANSWER)).toBe(
      'worked',
    );
    expect(turnCameTo({ opener: '', startedAt: undefined, events: [ANSWER] })).toBe('worked');
  });
});

describe('everything since the task was made', () => {
  const at = (minute: number, event: TranscriptEvent): TranscriptEvent => ({
    ...event,
    timestamp: `2026-09-01T10:0${minute}:00.000Z`,
  });
  const his = (text: string, inputSource?: 'native-queue' | 'harness'): TranscriptEvent => ({
    kind: 'message',
    role: 'user',
    text,
    ...(inputSource === undefined ? {} : { inputSource }),
  });
  const EDIT = call('Edit', { file_path: '/a' });
  const READ = call('Read', { file_path: '/a' });
  const since = (events: readonly TranscriptEvent[], limit = 400) => turnCameTo(sinceThen(events, AT, limit));

  it.each(['native-queue', 'harness', undefined] as const)(
    'should still count the work before a message that came on the way (%s)',
    source => {
      const events = [
        at(1, his('Fix the title of the menu.')),
        at(2, EDIT),
        at(3, his('And which version is this?', source)),
        at(4, READ),
        at(5, ANSWER),
      ];
      expect(since(events)).toBe('worked');
    },
  );

  it('should read two plain questions as answered, the second one sent on the way', () => {
    const events = [
      at(1, his('On which day do we get new fruit?')),
      at(2, READ),
      at(3, his('And in winter?', 'native-queue')),
      at(4, READ),
      at(5, ANSWER),
    ];
    expect(since(events)).toBe('answered');
    // The oldest event read is younger than the task: there may be more, so nobody can say.
    expect(since(events, 5)).toBe('worked');
    expect(since([{ ...at(0, his('before')), timestamp: '2026-08-31T10:00:00.000Z' }, ...events], 6)).toBe('answered');
  });

  it('should count work when nothing can be read', () => {
    expect(since([])).toBe('worked');
  });
});
