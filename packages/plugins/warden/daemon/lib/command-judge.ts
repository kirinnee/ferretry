/**
 * COMMAND JUDGE: the fixed rules that decide whether a command prompt is SAFE to answer Yes, and, when it is not, why
 * and what the ferret is told. The first of three deciders (fixed rules, then a decision API, then the smart model;
 * design: how-it-works "Who decides"); this slice is the rules only.
 *
 * ═══ THE RULE ═══
 *
 * SAFE means: the command could be read exactly, and every part of it is one the Moves classifier
 * (`classifyCommand`, reused, not copied) calls `safe_to_kill` — a read-only program with no redirect, no expansion, no
 * in-place flag and no program handed to another program — and none of it reaches the network or names a place secrets
 * live. EVERYTHING ELSE IS NOT SAFE. A command the rules do not know is a refusal, never a Yes: widening what is safe is
 * a decision for the owner, taken in the table below, not a side effect of a new tool.
 *
 * Builds, tests and lints (the classifier's `re_armable`) are NOT safe here on purpose: `make <anything>` is one head. They
 * are the decision API's and the smart model's later.
 *
 * ═══ PROOF LIMIT ═══
 *
 * A key press cannot prove the command. Yes approves what the prompt SHOWED when it was judged; it says nothing about what
 * then runs (a shell may expand a file, an alias may differ). The engine re-reads that the very same prompt is still up
 * immediately before it presses, and nothing here can do more.
 *
 * Pure and total: text in, a judgement out.
 */
import { classifyCommand } from '@ferretry/core-ferrets/contract';

/** Why a command is not safe: the closed set the nudge is chosen by. */
export type RefusalKind = 'unreadable' | 'delete' | 'script' | 'network' | 'install' | 'write' | 'other';

export type CommandJudgement =
  | { readonly safe: true }
  | { readonly safe: false; readonly kind: RefusalKind; readonly hint: string };

/** What the ferret is told after each refusal: fixed words, one way that is safer. Never the command, never pane text. */
export const REFUSAL_HINTS: Readonly<Record<RefusalKind, string>> = {
  unreadable: 'Send it again in plain commands.',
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

/** The longest command Claude's prompt shows whole; one that fills it was cut and cannot be judged. */
export const COMMAND_SHOWN_LIMIT = 500;

const words = (value: string): ReadonlySet<string> => new Set(value.split(' '));

const DELETE_HEADS = words('rm rmdir shred unlink trash');
const NETWORK_HEADS = words(
  'curl wget ssh scp sftp rsync nc ncat netcat telnet ftp http https xh httpie ping dig nslookup',
);
const GIT_NETWORK = words('push pull clone fetch ls-remote remote-add submodule');
const INSTALL_HEADS = words(
  'apt apt-get dpkg yum dnf rpm pacman apk brew snap flatpak pip pip3 gem cargo npm pnpm yarn bun go uv poetry composer bundle',
);
const INSTALL_VERBS = words('install add remove uninstall update upgrade up ci i get sync publish');
const INTERPRETER_HEADS = words(
  'bash sh zsh fish dash ksh python python3 node bun deno perl ruby php lua eval source exec xargs',
);
const WRITE_HEADS = words('cp mv tee dd ln chmod chown chgrp install touch mkdir truncate mkfifo patch');
const WRAPPERS = words('sudo doas env time nice ionice nohup setsid command builtin exec stdbuf timeout watch');
const ENV_DUMP_HEADS = words('printenv env set export declare');

/** Places secrets live, and words that name one: a read-only command on them is still a leak into the transcript. */
const SECRET_PLACES =
  /(?:^|[\s/='"])(?:\.ssh|\.aws|\.gnupg|\.netrc|\.npmrc|\.pypirc|\.kube|\.ferretry\w*|\.env(?:\.\w+)?|id_rsa|id_ed25519|shadow)(?:$|[\s/'"])|credential|secret|token|passw|api[_-]?key|private[_-]?key/iu;

const SEGMENTS = /\|\||&&|[|;&\n]/u;
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const SUBSTITUTION = /`|\$\(|<<|<\(|>\(/u;

const unquote = (word: string): string => word.replace(/^['"]|['"]$/gu, '');
const base = (word: string): string => unquote(word).split('/').at(-1) ?? '';

/** One segment: its program (past env assignments and wrappers), its other words, and whether a wrapper was used. */
interface Segment {
  readonly head: string;
  readonly rest: readonly string[];
  readonly privileged: boolean;
}

function segmentOf(text: string): Segment | undefined {
  const tokens = text.split(/\s+/u).filter(token => token !== '');
  let privileged = false;
  let at = 0;
  while (at < tokens.length) {
    const token = tokens[at] as string;
    if (ENV_ASSIGNMENT.test(token)) at += 1;
    else if (WRAPPERS.has(base(token)) && base(token) !== 'env') {
      privileged ||= base(token) === 'sudo' || base(token) === 'doas';
      at += 1;
      while (tokens[at]?.startsWith('-') === true) at += 1;
    } else break;
  }
  const head = tokens[at];
  return head === undefined ? undefined : { head: base(head), rest: tokens.slice(at + 1), privileged };
}

/** The refusal a single segment earns on its own, or `undefined` when none of the closed kinds fits it. */
function kindOf(segment: Segment, text: string): RefusalKind | undefined {
  const { head, rest } = segment;
  const verb = rest.find(word => !word.startsWith('-'));
  if (DELETE_HEADS.has(head)) return 'delete';
  if (head === 'find' && rest.includes('-delete')) return 'delete';
  if (head === 'git' && (verb === 'clean' || verb === 'rm')) return 'delete';
  if (NETWORK_HEADS.has(head)) return 'network';
  if (head === 'git' && verb !== undefined && GIT_NETWORK.has(verb)) return 'network';
  if (INSTALL_HEADS.has(head) && verb !== undefined && INSTALL_VERBS.has(verb)) return 'install';
  if (INTERPRETER_HEADS.has(head) || /^\.\.?\//u.test(head) || head.endsWith('.sh')) return 'script';
  if (WRITE_HEADS.has(head) || ((head === 'sed' || head === 'perl') && rest.some(word => /^-[a-z]*i/u.test(word))))
    return 'write';
  return text.includes('>') ? 'write' : undefined;
}

/** A refusal's rank when several segments each earn one: a delete anywhere is the one the ferret is told about. */
const RANK: readonly RefusalKind[] = ['delete', 'network', 'install', 'script', 'write', 'other'];

const refused = (kind: RefusalKind): CommandJudgement => ({ safe: false, kind, hint: REFUSAL_HINTS[kind] });

/**
 * Judges one command. `command` is what the ferret's own record says it asked to run (`undefined`: nothing could be read).
 * The ferret's task is not read by the fixed rules; the later deciders take it.
 */
export function judgeCommand(command: string | undefined): CommandJudgement {
  const text = command?.trim() ?? '';
  // A command that fills the shown limit (or ends in the clip mark) was cut: what is left proves nothing.
  if (text === '' || text.length >= COMMAND_SHOWN_LIMIT || text.endsWith('…')) return refused('unreadable');
  const segments = text
    .split(SEGMENTS)
    .map(part => part.trim())
    .filter(part => part !== '');
  const found = segments.flatMap(part => {
    const segment = segmentOf(part);
    return segment === undefined ? [] : [{ segment, kind: kindOf(segment, part) }];
  });
  const kinds = found.flatMap(entry => (entry.kind === undefined ? [] : [entry.kind]));
  const worst = RANK.find(kind => kinds.includes(kind));
  if (worst !== undefined) return refused(worst);
  // Several lines are several commands, and a line break can hide one: not read as one plain command.
  if (SUBSTITUTION.test(text) || text.includes('\n')) return refused('script');
  if (found.some(entry => entry.segment.privileged || ENV_DUMP_HEADS.has(entry.segment.head))) return refused('other');
  if (SECRET_PLACES.test(text)) return refused('other');
  return classifyCommand(text) === 'safe_to_kill' ? { safe: true } : refused('other');
}
