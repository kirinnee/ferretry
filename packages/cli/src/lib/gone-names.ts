/** The verbs that got another name or place, and what each is refused with (gathered by `gone-words.ts`). */
import type { GoneWord } from './gone-words.ts';

export const GONE_NAMES: readonly GoneWord[] = [
  { words: ['card', 'create'], now: ['task', 'new'] },
  { words: ['card'], now: ['task'] },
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
  { words: ['credential'], now: ['login'] },
  { words: ['fleet', 'recommend'], now: ['recommend'] },
  {
    words: ['fleet'],
    why: 'The runtimes are under fy runtime ls, the logins under fy login ls, and which to start a ferret on under fy recommend.',
    command: typed => `${typed.binary} runtime ls`,
  },
  // One harness at a time now. No placeholder in a command: a shell reads `<`, `|` and `>` as orders.
  {
    words: ['harness', 'status'],
    why: 'It asks one harness at a time, claude-code or codex.',
    command: typed => `${typed.binary} harness claude-code status${typed.rest === '' ? '' : ` ${typed.rest}`}`,
  },
  {
    words: ['harness', 'update'],
    why: 'It updates one harness at a time, claude-code or codex.',
    command: typed => {
      const words = typed.rest.split(' ');
      const named = words.find(word => word === 'claude' || word === 'codex');
      const rest = words.filter(word => word !== named).join(' ');
      return `${typed.binary} harness ${named === 'codex' ? 'codex' : 'claude-code'} update${rest === '' ? '' : ` ${rest}`}`;
    },
  },
  {
    words: ['topic', 'agenda', 'ls'],
    command: typed => {
      // Read from the line as typed: which of its flags took a value is not known here.
      const id = /(?:^|[ =])'?\^?A(\d+)'?(?= |$)/u.exec(typed.rest)?.[1];
      return `${typed.binary} topic ${id === undefined ? 'ls' : `items T${id}`}`;
    },
  },
];
