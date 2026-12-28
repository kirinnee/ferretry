/**
 * WHICH COMMANDS HAND WORK OVER: a commit, a push, a pull request. For a harness whose tool requests reach the daemon (ACP); Claude and
 * Codex look in their own shell, before anything leaves it (`task-hook.ts`), and both are held to one table of commands
 * (`contract/testing/hand-over-commands.ts`).
 *
 * Read, never run: quoted words and the bodies of here-documents are opaque, so a commit named in a text is none. What cannot be read is
 * let through: this is a reminder with a lock, not a wall. Pure and total.
 */
export interface HandOver {
  readonly act: 'commit' | 'push' | 'pull-request';
  /** The folder the command goes to first, as it is written (`cd x`, `git -C x`); absent: where the shell stands. */
  readonly folder?: string;
  /** The folder is written in a way nobody can read here (quoted, a variable, `--git-dir`). */
  readonly unsure?: true;
}

interface Word {
  readonly text: string;
  /** It holds a quoted or escaped part. */
  readonly opaque: boolean;
}
/** One simple command: its words, up to a separator. */
type Simple = readonly Word[];

const SEPARATORS = ';&|(){}\n';
const HEREDOC = /^<<(?!<)(-?)[ \t]*(['"]?)([A-Za-z_][A-Za-z_0-9]*)\2/u;

/** The simple commands of a shell text, in order. */
const simpleCommands = (text: string): readonly Simple[] => {
  const found: Word[][] = [[]];
  const bodies: { readonly end: string; readonly tabs: boolean }[] = [];
  let word: { text: string; opaque: boolean } | undefined;
  const close = (): void => {
    if (word !== undefined) found.at(-1)?.push(word);
    word = undefined;
  };
  const add = (piece: string, opaque: boolean): void => {
    word = { text: (word?.text ?? '') + piece, opaque: (word?.opaque ?? false) || opaque };
  };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] as string;
    if (char === '\\') {
      if (text[at + 1] !== '\n') add('Q', true);
      at += 1;
    } else if (char === "'" || char === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== char) end += char === '"' && text[end] === '\\' ? 2 : 1;
      add('Q', true);
      at = end;
    } else if (char === '#' && word === undefined) {
      const line = text.indexOf('\n', at);
      at = (line === -1 ? text.length : line) - 1;
    } else if (char === '<' && HEREDOC.test(text.slice(at, at + 200))) {
      const [whole, tabs, , end] = HEREDOC.exec(text.slice(at, at + 200)) as unknown as [
        string,
        string,
        string,
        string,
      ];
      close();
      bodies.push({ end, tabs: tabs === '-' });
      at += whole.length - 1;
    } else if (SEPARATORS.includes(char)) {
      close();
      found.push([]);
      if (char === '\n')
        for (const body of bodies.splice(0)) {
          let line: string;
          do {
            const next = text.indexOf('\n', at + 1);
            const stop = next === -1 ? text.length : next;
            line = text.slice(at + 1, stop);
            at = stop;
          } while (at < text.length && (body.tabs ? line.replace(/^\t+/u, '') : line) !== body.end);
          // The line break behind the last body ends no command of its own.
        }
    } else if (char === ' ' || char === '\t' || char === '\r' || char === '<' || char === '>') close();
    else add(char, false);
  }
  close();
  return found.filter(words => words.length > 0);
};

/** Words that only stand in front of a command, with the options of theirs that take a word more. */
const BEFORE: Readonly<Record<string, readonly string[]>> = {
  time: [],
  nohup: [],
  env: ['-u', '--unset', '-C', '--chdir'],
  nice: ['-n', '--adjustment'],
  timeout: ['-k', '-s', '--kill-after', '--signal'],
};
const KEYWORDS = new Set(['then', 'do', 'else', 'if', 'while', 'until', '!']);
/** Options of `git` that take a word more. */
const GIT_TAKES = new Set(['-c', '--namespace', '--config-env']);
/** With one of these it is no new work handed over: the last commit again, a try, tags, a branch taken away. */
const HARMLESS: Readonly<Record<string, readonly string[]>> = {
  commit: ['--amend', '--dry-run'],
  push: ['--tags', '--delete', '--dry-run', '-d', '-n'],
};

/** The place where the command itself begins, behind assignments, keywords and runners; `undefined`: it runs nothing that is read here. */
const startOf = (words: Simple): number | undefined => {
  let at = 0;
  const past = (takes: readonly string[]): void => {
    at += 1;
    while (at < words.length && (words[at] as Word).text.startsWith('-'))
      at += takes.includes((words[at] as Word).text) ? 2 : 1;
  };
  while (at < words.length) {
    const { text } = words[at] as Word;
    const name = text.slice(text.lastIndexOf('/') + 1);
    if (KEYWORDS.has(text) || (text.includes('=') && !text.startsWith('='))) at += 1;
    else if (name === 'command') {
      if (/^-[vV]$/u.test(words[at + 1]?.text ?? '')) return undefined;
      past([]);
    } else if (name === 'timeout') {
      past(BEFORE.timeout ?? []);
      at += 1;
    } else if (BEFORE[name] !== undefined) past(BEFORE[name]);
    else if (name === 'direnv') {
      if (words[at + 1]?.text !== 'exec') return undefined;
      at += 3;
    } else if (name === 'nix') {
      const behind = words.findIndex((word, n) => n > at && (word.text === '-c' || word.text === '--command'));
      if (behind === -1) return undefined;
      at = behind + 1;
    } else return at;
  }
  return undefined;
};

const joined = (base: string | undefined, next: string): string =>
  base === undefined || next.startsWith('/') ? next : `${base}/${next}`;

/** Every hand-over in a command, in order: a shell text, or the words of a program that no shell reads. */
export const handsOver = (command: string | readonly string[]): readonly HandOver[] => {
  if (typeof command !== 'string') {
    const [shell, flag, script] = command;
    if (/^(?:.*\/)?(?:ba|z|da)?sh$/u.test(shell ?? '') && /^-l?c$/u.test(flag ?? '') && script !== undefined)
      return handsOver(script);
  }
  const commands: readonly Simple[] =
    typeof command === 'string' ? simpleCommands(command) : [command.map(text => ({ text, opaque: false }))];
  const found: HandOver[] = [];
  let folder: string | undefined;
  let unsure = false;
  for (const words of commands) {
    const start = startOf(words);
    if (start === undefined) continue;
    const program = (words[start] as Word).text;
    const name = program.slice(program.lastIndexOf('/') + 1);
    const rest = words.slice(start + 1);
    if (name === 'cd') {
      const to = rest[0];
      if (to === undefined || to.opaque || /^[-~]|\$/u.test(to.text)) unsure = true;
      else folder = joined(folder, to.text);
      continue;
    }
    if (name === 'gh' && rest[0]?.text === 'pr' && rest[1]?.text === 'create') found.push({ act: 'pull-request' });
    if (name !== 'git') continue;
    let at = 0;
    let where = folder;
    let blind = unsure;
    while (at < rest.length && (rest[at] as Word).text.startsWith('-')) {
      const option = (rest[at] as Word).text;
      const value = rest[at + 1];
      if (option === '-C') {
        if (value === undefined || value.opaque || value.text.includes('$')) blind = true;
        else where = joined(where, value.text);
      } else if (option.startsWith('--git-dir') || option.startsWith('--work-tree')) blind = true;
      at += option === '-C' || option === '--git-dir' || option === '--work-tree' || GIT_TAKES.has(option) ? 2 : 1;
    }
    const act = rest[at]?.text;
    if (act !== 'commit' && act !== 'push') continue;
    if (rest.slice(at + 1).some(word => HARMLESS[act]?.includes(word.text) === true)) continue;
    found.push({ act, ...(where === undefined ? {} : { folder: where }), ...(blind ? { unsure: true as const } : {}) });
  }
  return found;
};
