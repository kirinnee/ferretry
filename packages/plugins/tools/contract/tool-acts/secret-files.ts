import { readConfigText } from '@ferretry/std/yaml';

/**
 * A FILE A COMMAND NAMES, AS IT IS SHOWN ON THE AGENDA. The agenda is stored, searched, shown on every device and read by other ferrets, so a
 * Kubernetes Secret in a file is shown by what is KNOWN to be harmless and nothing else: apiVersion, kind, type, the name and namespace, and
 * the NAMES under data and stringData each with its count of characters. Every value, every note (also the copy of the whole Secret that
 * `kubectl get -o yaml` leaves in an annotation) and every comment stays out, and the line says how much is hidden. What cannot be taken
 * apart for sure (a document that does not read, a Secret inside a List, a kind that names a Secret in any other spelling) is not shown at
 * all, and its yes is for once only. The yes is bound to the whole real text (the caller hashes that, not this). The Vault's mask is applied
 * on top by the caller: it knows only what is in the Vault. A ConfigMap with a password in it is shown as it is: that is a declared limit.
 */

export type ShownFile = { readonly text: string; readonly changed: boolean } | { readonly hidden: true };

const SECRET_WORD = /secret/iu;
const SHORT = 100;
const hiddenWords = (value: unknown): string => `(hidden, ${[...String(value)].length} characters)`;
const plain = (value: unknown): string => {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  const cut = [...text.replace(/[\r\n]+/gu, ' ')].slice(0, SHORT).join('');
  return /^[A-Za-z0-9._/:@+-]+$/u.test(cut) ? cut : JSON.stringify(cut);
};

type Verdict =
  | { readonly kind: 'plain' }
  | { readonly kind: 'secret'; readonly shown: string }
  | { readonly kind: 'hidden' };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** What a parsed Secret shows: only what is known to be harmless. */
function secretSummary(secret: Record<string, unknown>, sourceLines: number): string {
  const metadata = isRecord(secret.metadata) ? secret.metadata : {};
  const out: string[] = [];
  const put = (key: string, value: unknown): void => {
    if (typeof value === 'string' && value !== '') out.push(`${key}: ${plain(value)}`);
  };
  put('apiVersion', secret.apiVersion);
  out.push('kind: Secret');
  put('type', secret.type);
  out.push('metadata:');
  put('  name', metadata.name);
  put('  namespace', metadata.namespace);
  for (const key of ['data', 'stringData'] as const) {
    const names = secret[key];
    if (!isRecord(names)) continue;
    out.push(`${key}:`);
    for (const [name, value] of Object.entries(names)) out.push(`  ${plain(name)}: ${hiddenWords(value)}`);
  }
  out.push(`# The rest is hidden: ${sourceLines} lines of this document are not shown.`);
  return out.join('\n');
}

/** One parsed document: a plain text, a Secret that is shown by its summary, or one that cannot be taken apart. */
function judge(value: unknown, sourceLines: number): Verdict {
  if (Array.isArray(value)) {
    for (const item of value) if (judge(item, sourceLines).kind !== 'plain') return { kind: 'hidden' };
    return { kind: 'plain' };
  }
  if (!isRecord(value)) return { kind: 'plain' };
  const { kind } = value;
  if (kind !== undefined && SECRET_WORD.test(typeof kind === 'string' ? kind : JSON.stringify(kind))) {
    // Only a plain `Secret` is taken apart; any other spelling of a kind that names one (SecretList, a tag, a list) is not.
    return kind === 'Secret' ? { kind: 'secret', shown: secretSummary(value, sourceLines) } : { kind: 'hidden' };
  }
  // A List (or anything else) that holds a Secret deeper down: not taken apart.
  for (const inner of Object.values(value)) if (judge(inner, sourceLines).kind !== 'plain') return { kind: 'hidden' };
  return { kind: 'plain' };
}

/** The text as it may be shown, or that it may not be shown at all. */
export function shownFile(text: string): ShownFile {
  if (!SECRET_WORD.test(text)) return { text, changed: false };
  // Each document apart: a line that is `---` alone ends one, in YAML and so here.
  const parts = text.split(/^(---[ \t]*(?:#.*)?)$/mu);
  const out: string[] = [];
  let changed = false;
  for (const part of parts) {
    if (/^---[ \t]*(?:#.*)?$/u.test(part) || !SECRET_WORD.test(part)) {
      out.push(part);
      continue;
    }
    // A tag (`kind: !!str Secret`, `!<tag:…>`) is another spelling the reader does not vouch for: a document that holds one and the word is not shown.
    if (/(^|[\s:[,{-])!/mu.test(part)) return { hidden: true };
    const read = readConfigText(part);
    if (!read.ok) return { hidden: true };
    const verdict = judge(read.read.value, part.split('\n').length);
    if (verdict.kind === 'hidden') return { hidden: true };
    if (verdict.kind === 'secret') {
      out.push(`\n${verdict.shown}\n`);
      changed = true;
    } else out.push(part);
  }
  return { text: out.join(''), changed };
}
