/**
 * COMMAND JUDGE: the fixed rules that decide whether a command prompt is SAFE to answer Yes, and, when it is not, why
 * and what the ferret is told. The first decider (fixed rules, then a decision API that can only refuse;
 * design: how-it-works "Who decides"); this file is the rules only.
 *
 * ═══ THE RULE ═══
 *
 * SAFE means one thing: the command is on Warden's own RUN allowlist ({@link isAllowedRun}: one plain line, an exact
 * head from a short closed list, only listed options, only relative non-secret paths) AND the prompt showed it as ONE
 * line with no description under it. REFUSE IS THE DEFAULT: a command the list does not name, a prompt whose shape
 * leaves room for command text in a second line, or a command nobody could read is a refusal, never a Yes. The Moves
 * classifier is NOT consulted: it answers "can I interrupt this", not "can I let it start".
 *
 * PROVENANCE. A Yes is only ever pressed on a command that came from a TRUSTED source: the exact input of the transcript's
 * `tool_use` ({@link CommandProvenance} `transcript`). A command read off the pane can be forged by the very text it shows
 * (a fake header inside a multi-line command), so even one that passes the allowlist is refused with the gentle
 * `untrusted` hint, which blames nobody and tells the ferret nothing of the command.
 *
 * The kind of a refusal only picks the hint the ferret is told; it never decides safety.
 *
 * ═══ PROOF LIMIT ═══
 *
 * A key press cannot prove the command. Yes approves what the prompt SHOWED when it was judged; it says nothing about what
 * then runs. The engine re-reads that the very same prompt is still up immediately before it presses, and nothing here can
 * do more. The command comes from Ferrets' record of the prompt; the transcript's exact tool call is the follow-up seam.
 *
 * Pure and total: text in, a judgement out.
 */
import { COMMAND_SHOWN_LIMIT } from '@ferretry/core-ferrets/contract';
import { isAllowedRun } from './run-allowlist.ts';

/** Why a command is not safe: the closed set the nudge is chosen by. */
export type RefusalKind =
  | 'untrusted'
  | 'unreadable'
  | 'described'
  | 'delete'
  | 'script'
  | 'network'
  | 'install'
  | 'write'
  | 'other';

export type CommandJudgement =
  | { readonly safe: true }
  | { readonly safe: false; readonly kind: RefusalKind; readonly hint: string };

/** What the ferret is told after each refusal: fixed words, one way that is safer. Never the command, never pane text. */
export const REFUSAL_HINTS: Readonly<Record<RefusalKind, string>> = {
  untrusted: "Warden can't approve this one yet. Ask again later, or use a plain read command.",
  unreadable: 'Send it again in plain commands.',
  described:
    'Send the same command again with no description (the description is optional), on one short line, so the prompt is one line and can be approved.',
  delete: "Use Ferretry's safe delete instead of rm (it deletes only inside your own folders).",
  script: 'Split it into plain commands: one program per call, no scripts, no substitutions.',
  network: 'Use your web tools instead of curl, wget or ssh; network commands are not approved on the spot.',
  install: "Installing is the owner's call: use what is already installed, or ask your lead.",
  write: 'Write only inside your own folders, with your file tools instead of redirects, cp or mv.',
  other: 'Use plain read-only commands, or ask your lead to approve this one.',
};

/** The sentence typed to a ferret whose prompt Warden declined. */
export const refusalNudge = (kind: RefusalKind): string =>
  `Warden declined your last command prompt (it did not run). ${REFUSAL_HINTS[kind]}`;

/** The longest command a card carries: the contract's one limit. A record's `what` that FILLS it was cut and cannot be judged. */
export { COMMAND_SHOWN_LIMIT };

const words = (value: string): ReadonlySet<string> => new Set(value.split(' '));

const DELETE_HEADS = words('rm rmdir shred unlink trash');
const NETWORK_HEADS = words(
  'curl wget ssh scp sftp rsync nc ncat netcat telnet ftp http https xh httpie ping dig nslookup push pull clone fetch',
);
const INSTALL_HEADS = words(
  'apt apt-get dpkg yum dnf rpm pacman apk brew snap flatpak pip pip3 gem cargo npm pnpm yarn bun go uv poetry composer bundle',
);
const INSTALL_VERBS = words('install add remove uninstall update upgrade up ci i get sync publish');
const SCRIPT_HEADS = words(
  'bash sh zsh fish dash ksh python python3 node deno perl ruby php lua eval source exec xargs awk sed env watch nohup timeout',
);
const WRITE_HEADS = words('cp mv tee dd ln chmod chown chgrp install touch mkdir truncate mkfifo patch');

/** The hint a refused command earns: a loose reading of its words, used ONLY to choose what the ferret is told. */
function refusalKindOf(text: string): RefusalKind {
  const given = text.toLowerCase().split(/[^a-z0-9_.-]+/u);
  const has = (heads: ReadonlySet<string>): boolean => given.some(word => heads.has(word));
  if (has(DELETE_HEADS) || given.includes('-delete') || given.includes('clean')) return 'delete';
  if (has(NETWORK_HEADS)) return 'network';
  if (has(INSTALL_HEADS) && has(INSTALL_VERBS)) return 'install';
  if (has(SCRIPT_HEADS) || /[`$]|<<|\n|\.\//u.test(text)) return 'script';
  if (has(WRITE_HEADS) || text.includes('>')) return 'write';
  return 'other';
}

/**
 * Whether the RAW string is the bytes that were allowlisted: printable ASCII only (space to `~`), nothing at either end. Every
 * other byte (CR, LF, tab, vertical tab, form feed, BOM, NBSP, zero-width, any control or non-ASCII character) is something a
 * trim, a fold of whitespace or a terminal can hide or reinterpret, so a transcript command holding one is never approved.
 */
export const isPlainCommand = (raw: string): boolean => raw === raw.trim() && /^[\x20-\x7e]+$/u.test(raw);

/** Where a command came from: the pane's own words (a screen reading, never proof) or the ferret's transcript tool call (Claude's own record). */
export type CommandProvenance = 'pane' | 'transcript';

const refused = (kind: RefusalKind): CommandJudgement => ({ safe: false, kind, hint: REFUSAL_HINTS[kind] });

/** The gentle refusal for a command the rules would allow but a Yes cannot be proved for on this frame. */
export const UNTRUSTED: CommandJudgement = refused('untrusted');

/**
 * Judges one command. `command` is what the ferret's own record says it asked to run (`undefined`: nothing could be read);
 * `detail` is the line the record kept under it, when there was one. A second line could itself be command text (a command
 * that wrapped, or two commands), so a prompt with one is never approved. The ferret's task is not read by the fixed rules.
 */
export function judgeCommand(
  command: string | undefined,
  detail: string | undefined,
  provenance: CommandProvenance,
): CommandJudgement {
  const text = command?.trim() ?? '';
  // A command that fills the shown limit (or ends in the clip mark) was cut: what is left proves nothing.
  if (text === '' || text.length >= COMMAND_SHOWN_LIMIT || text.endsWith('…')) return refused('unreadable');
  const allowed = isAllowedRun(text);
  // The transcript's raw string is judged BEFORE any trim: bytes the trim dropped are not the bytes that were allowlisted.
  // A command the rules would allow is refused without blame; any other keeps the hint of its own kind.
  if (provenance === 'transcript' && !isPlainCommand(command ?? ''))
    return refused(allowed ? 'untrusted' : refusalKindOf(text));
  // Only the transcript's own record may be approved; a pane command that passes the allowlist is refused without blame.
  if (allowed && provenance !== 'transcript') return refused('untrusted');
  // A second line could be command text, so it is never approved; the hint follows the command itself: one that passes the
  // allowlist is told to resend it with no description, any other gets the hint of its own kind.
  if (detail !== undefined) return refused(allowed ? 'described' : refusalKindOf(text));
  return allowed ? { safe: true } : refused(refusalKindOf(text));
}

// ═══ THE THREE ANSWERS (a ferret that works alone) ═══
//
// YES: only a command {@link judgeCommand} calls safe (the short list, byte for byte). NO (Esc and the hint): only a command that
// is DANGEROUS by its PROGRAM, read from a closed list below (never the loose words {@link refusalKindOf} searches, which would say
// No to `git log --grep rm`, `bun run clean` or `cat clean.md`). EVERYTHING ELSE stands: no key, the question is left for the
// owner. Not sure is never a No: it stands.

/** What Warden answers a command question of a ferret that works alone. */
export type CommandAnswer = 'yes' | 'no' | 'stand';

const DANGEROUS_PROGRAMS = words('rm rmdir shred unlink trash sudo doas su pkexec');
/** Programs that only carry another program: the first word AFTER them is the program that runs. */
const WRAPPERS = words('env command exec nohup time nice');

/** The parts of a command line, split at an unquoted `;`, `&`, `|`, `(`, a backtick and a line break; a quoted part stays in its part. */
function partsOf(command: string): readonly string[] {
  const parts: string[] = [];
  let current = '';
  let quote: string | undefined;
  for (const char of command) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      current += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      current += char;
    } else if (';&|(`\n'.includes(char)) {
      parts.push(current);
      current = '';
    } else current += char;
  }
  parts.push(current);
  return parts;
}

const unquote = (token: string): string => token.replace(/^["']+|["']+$/gu, '');

/** Whether a word names a FILE that is a secret: `.env*`, `.ssh`, `*.pem`, `*.key`, `id_rsa` and the like, credentials files, `auth.json`. */
function namesSecretFile(raw: string): boolean {
  const token = unquote(raw).replace(/\/+$/u, '');
  const segments = token.split('/');
  const base = (segments[segments.length - 1] ?? '').toLowerCase();
  return (
    segments.includes('.ssh') ||
    base.startsWith('.env') ||
    /\.(?:pem|key)$/u.test(base) ||
    /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)/u.test(base) ||
    base === 'credentials' ||
    base.startsWith('credentials.') ||
    base === 'auth.json'
  );
}

/** One part of a command line: is its first program one of the dangerous ones, or does it name a secret file. */
function dangerousPart(part: string): boolean {
  const tokens = part
    .trim()
    .split(/\s+/u)
    .filter(token => token !== '');
  let at = 0;
  while (at < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[at] ?? '') || WRAPPERS.has(tokens[at] ?? '')))
    at += 1;
  const program = unquote(tokens[at] ?? '')
    .split('/')
    .pop()
    ?.toLowerCase();
  if (program === undefined || program === '') return false;
  const args = tokens.slice(at + 1);
  if (DANGEROUS_PROGRAMS.has(program)) return true;
  if (args.some(namesSecretFile)) return true;
  if (program === 'find') return args.includes('-delete');
  if (program !== 'git') return false;
  // The git subcommand: the first word that is not an option (and not the value of -C or -c).
  let sub = 0;
  while (sub < args.length && (args[sub] ?? '').startsWith('-'))
    sub += args[sub] === '-C' || args[sub] === '-c' ? 2 : 1;
  const verb = args[sub];
  if (verb === 'clean') return true;
  if (verb !== 'push') return false;
  return args
    .slice(sub + 1)
    .some(
      arg =>
        arg === '--force' ||
        arg.startsWith('--force-with-lease') ||
        arg === '--delete' ||
        arg === '--mirror' ||
        /^-[a-z]*[fd][a-z]*$/u.test(arg) ||
        arg.startsWith('+'),
    );
}

/** Whether a command is dangerous by the first program of any of its parts (`rm`, `sudo`, a force push, a secret file, ...). */
export function isDangerousCommand(command: string): boolean {
  return partsOf(command).some(dangerousPart);
}

/**
 * The answer to a command question of a ferret that works alone. YES only when {@link judgeCommand} says safe; NO only when a part of
 * the command (or of the line the prompt shows under it, which could be a second command) is dangerous by its PROGRAM; everything else,
 * including every doubt, stands. A danger that is plainly there wins over a doubt about the rest of the line (a clipped or odd one).
 */
export function answerOf(
  command: string | undefined,
  detail: string | undefined,
  provenance: CommandProvenance,
): CommandAnswer {
  const ruled = judgeCommand(command, detail, provenance);
  if (ruled.safe) return 'yes';
  if (command === undefined) return 'stand';
  return isDangerousCommand(detail === undefined ? command : `${command}\n${detail}`) ? 'no' : 'stand';
}
