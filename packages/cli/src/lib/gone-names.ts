/** The verbs that got another name or place, and what each is refused with (gathered by `gone-words.ts`). */
import type { GoneWord, TypedLine } from './gone-words.ts';

/**
 * The words that stood under `fy card` and `fy credential` and stand under `fy task` and `fy login` now. Written down, not guessed: a
 * word that is not here (an older `ls`, a slip) would make a "new command" that is none, and refuse its reader a second time.
 */
const TASK_WORDS =
  'adopt answer approve assign block claim clarify comments depend design drop edit file focus link merge-gate mode new note order patch progress refile reparent show skip spec stage supersede triage unblock undepend unknown';
const LOGIN_WORDS = 'add budget check disable enable label ls presets rm signin signout test';
const under = (gone: string, now: string, words: string): readonly GoneWord[] =>
  words.split(' ').map(word => ({ words: [gone, word], now: [now, word] }));

const HARNESSES: Readonly<Record<string, string>> = {
  claude: 'claude-code',
  'claude-code': 'claude-code',
  codex: 'codex',
};
/** One harness at a time now: the one that was named, else Claude Code. No placeholder: a shell reads `<`, `|` and `>` as orders. */
const oneHarness =
  (act: string) =>
  (typed: TypedLine): string => {
    const words = typed.rest.split(' ');
    const named = words.find(word => Object.hasOwn(HARNESSES, word));
    const rest = words.filter(word => word !== '' && word !== named);
    return [typed.binary, 'harness', HARNESSES[named ?? 'claude'], act, ...rest].join(' ');
  };

/** A topic as it may stand in an old line: `T12`, `A12`, `^A12`, `#T12`, a sign in the quotes a shell wants. */
const TOPIC = /^'?[\^#!]?[AT](\d+)'?$/u;

export const GONE_NAMES: readonly GoneWord[] = [
  ...under('card', 'task', TASK_WORDS),
  ...under('credential', 'login', LOGIN_WORDS),
  { words: ['card', 'create'], now: ['task', 'new'] },
  { words: ['card', 'ls'], now: ['board'] },
  { words: ['card', 'list'], now: ['board'] },
  // No command of its own: the tasks are listed by `fy board`, and what can be done with one is in the help.
  {
    words: ['card'],
    why: 'It is a task now, and fy board lists the tasks.',
    command: typed => `${typed.binary} task --help`,
  },
  { words: ['task', 'create'], now: ['task', 'new'] },
  { words: ['daemon', 'update'], now: ['update'] },
  { words: ['daemon', 'tunnel'], now: ['tunnel'] },
  { words: ['daemon', 'import'], now: ['runtime', 'link'] },
  { words: ['connector'], now: ['mcp-server'] },
  { words: ['migrate'], now: ['ferret', 'move'] },
  { words: ['session', 'compact-at'], now: ['compact-at'] },
  { words: ['import', 'conversations'], now: ['link'] },
  { words: ['credentials'], now: ['login', 'ls'] },
  { words: ['logins'], now: ['login', 'ls'] },
  { words: ['credential', 'remove'], now: ['login', 'rm'] },
  {
    words: ['credential'],
    why: 'A credential is a login, and this lists them.',
    command: typed => `${typed.binary} login ls`,
  },
  {
    words: ['fleet', 'recommend'],
    // `--no-usage` skipped a slow read of the quota that no longer is one, and `fy recommend` does not know it.
    command: typed =>
      [typed.binary, 'recommend', ...typed.rest.split(' ').filter(word => word !== '' && word !== '--no-usage')].join(
        ' ',
      ),
  },
  {
    words: ['fleet'],
    why: 'The runtimes are under fy runtime ls, the logins under fy login ls, and which to start a ferret on under fy recommend.',
    command: typed => `${typed.binary} runtime ls`,
  },
  {
    words: ['harness', 'status'],
    why: 'It asks one harness at a time, claude-code or codex.',
    command: oneHarness('status'),
  },
  {
    words: ['harness', 'update'],
    why: 'It updates one harness at a time, claude-code or codex.',
    command: oneHarness('update'),
  },
  {
    words: ['topic', 'agenda', 'ls'],
    command: typed => {
      // Read from the line as typed: which of its flags took a value is not known here. The id was typed with every sign there was.
      const words = typed.rest.split(' ').flatMap(word => {
        const given = /^'?--topic=(.*)$/u.exec(word)?.[1];
        return given === undefined ? [word] : ['--topic', given];
      });
      // The word behind `--topic`, else the first that names a topic: `--before A3` names an item.
      const flag = words.indexOf('--topic');
      const at = flag < 0 ? words.findIndex(word => TOPIC.test(word)) : flag + 1;
      const id = TOPIC.exec(words[at] ?? '')?.[1];
      if (id === undefined) return `${typed.binary} topic ls`;
      // `fy topic items` prints one way only, so it knows no `--json`.
      const rest = words.filter((word, index) => index !== at && !['', '--topic', '--json'].includes(word));
      return [typed.binary, 'topic', 'items', `T${id}`, ...rest].join(' ');
    },
  },
];
