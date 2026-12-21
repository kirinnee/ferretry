/**
 * WHAT A FERRET TYPED AFTER `ssh`, READ THE WAY OPENSSH READS IT (W3-3b). Pure: no process, no file.
 *
 * The one question is where the DESTINATION is. ssh's own option table says which flags take a word (`-p 2222`) and which do
 * not (`-v`), so the first word that is neither a flag nor a flag's word is the destination, and what follows is the remote
 * command. A destination that reads as a pinned server gets Ferretry's key; anything else is left to plain ssh, untouched.
 */

/** Flags that take no word (OpenSSH `ssh.c`'s getopt string, the part before the first colon). */
const FLAGS = new Set('46AaCfGgKkMNnqsTtVvXxYy');
/** Flags that take a word. */
const WITH_WORD = new Set('BbcDEeFIiJLlmOoPpQRSWw');

/** An option with the word it took, as written (`-o` then `StrictHostKeyChecking=no`). */
export interface SshOption {
  readonly flag: string;
  readonly word?: string;
}

export interface SshArgv {
  readonly options: readonly SshOption[];
  /** The destination as written: `host`, `user@host` or an `ssh://` URI. `undefined` when there is none. */
  readonly destination?: string;
  /** Everything after the destination: the remote command, as typed. */
  readonly command: readonly string[];
}

/**
 * Splits `argv` into options, destination and remote command. `undefined` when it cannot be read (an option cut short, a flag
 * ssh does not have): the caller then does not treat it as a Ferretry server at all.
 */
export function readSshArgv(argv: readonly string[]): SshArgv | undefined {
  const options: SshOption[] = [];
  let at = 0;
  while (at < argv.length) {
    const word = argv[at] as string;
    if (word === '--') {
      at += 1;
      break;
    }
    if (!word.startsWith('-') || word === '-') break;
    // A cluster of flags (`-vvp22`, `-Tn`): each letter is a flag until one takes a word, which is the rest of the cluster or the next word.
    let letter = 1;
    at += 1;
    while (letter < word.length) {
      const flag = word[letter] as string;
      if (FLAGS.has(flag)) {
        options.push({ flag });
        letter += 1;
        continue;
      }
      if (!WITH_WORD.has(flag)) return undefined;
      const rest = word.slice(letter + 1);
      if (rest !== '') options.push({ flag, word: rest });
      else {
        const next = argv[at];
        if (next === undefined) return undefined;
        options.push({ flag, word: next });
        at += 1;
      }
      letter = word.length;
    }
  }
  const destination = argv[at];
  return destination === undefined ? { options, command: [] } : { options, destination, command: argv.slice(at + 1) };
}

export interface SshDestination {
  readonly user?: string;
  readonly host: string;
  readonly port?: number;
}

/**
 * Where the destination and the options say to connect. `user@host`, a bare host (the user then comes from `-l`), or
 * `ssh://user@host[:port]`; the port is `-p`'s, else the URI's, else 22 (written as absent). `undefined` for anything else (a
 * bracketed address, a host alias with odd characters): such a destination is never a Ferretry server.
 */
export function destinationOf(read: SshArgv): SshDestination | undefined {
  if (read.destination === undefined) return undefined;
  let text = read.destination;
  let uriPort: number | undefined;
  if (text.startsWith('ssh://')) {
    text = text.slice('ssh://'.length).replace(/\/+$/u, '');
    const colon = text.lastIndexOf(':');
    if (colon !== -1 && /^[0-9]{1,5}$/u.test(text.slice(colon + 1))) {
      uriPort = Number(text.slice(colon + 1));
      text = text.slice(0, colon);
    }
  }
  const at = text.lastIndexOf('@');
  const typedUser = at === -1 ? undefined : text.slice(0, at);
  const host = (at === -1 ? text : text.slice(at + 1)).toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u.test(host)) return undefined;
  const flagUser = read.options.find(option => option.flag === 'l')?.word;
  const flagPort = read.options.find(option => option.flag === 'p')?.word;
  let port = uriPort;
  if (flagPort !== undefined) {
    if (!/^[0-9]{1,5}$/u.test(flagPort)) return undefined;
    port = Number(flagPort);
  }
  const user = typedUser ?? flagUser;
  return {
    ...(user === undefined || user === '' ? {} : { user }),
    host,
    ...(port === undefined || port === 22 ? {} : { port }),
  };
}

/**
 * The options a ferret may add to a connection that uses a Ferretry key: the ones that change how long ssh waits or how loud it
 * is, and `-p`/`-l` (read into the destination). Everything else (`-o`, `-F`, `-i`, `-J`, `-A`, a proxy, a forward) could
 * reroute the key or the connection, so it is refused in words.
 */
const SAFE_FLAGS = new Set('46qvTtnxCNs');
const SAFE_O = new Set(['connecttimeout', 'serveraliveinterval', 'serveralivecountmax', 'batchmode', 'loglevel']);

/** The first option a connection with a Ferretry key must not carry, spelled as typed; `undefined` when every option is safe. */
export function forbiddenOption(read: SshArgv): string | undefined {
  for (const option of read.options) {
    if (option.flag === 'p' || option.flag === 'l') continue;
    if (option.flag === 'o') {
      // One name and one plain value, nothing else on the line (ssh reads the whole word as one config line).
      const line = /^([A-Za-z]+)[=\s]+([A-Za-z0-9]+)$/u.exec(option.word ?? '');
      if (line !== null && SAFE_O.has((line[1] as string).toLowerCase())) continue;
      return `-o ${option.word ?? ''}`.trim();
    }
    if (option.word === undefined && SAFE_FLAGS.has(option.flag)) continue;
    return `-${option.flag}${option.word === undefined ? '' : ` ${option.word}`}`;
  }
  return undefined;
}

/** The `-o` words of the safe list a ferret typed, passed on as they were. */
export const safeOptionArgs = (read: SshArgv): readonly string[] =>
  read.options.flatMap(option => {
    if (option.flag === 'p' || option.flag === 'l') return [];
    return option.word === undefined ? [`-${option.flag}`] : [`-${option.flag}`, option.word];
  });
