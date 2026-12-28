/**
 * A FILE A COMMAND NAMES, AS IT IS SHOWN ON THE AGENDA. The agenda is stored, searched, shown on every device and read by other ferrets, so a
 * Kubernetes Secret in a file never stands there with its values: each value under `data` and `stringData` becomes "(hidden, N characters)",
 * the names stay. The yes is still bound to the whole real text (the caller hashes that, not this). What cannot be taken apart for sure
 * (a Secret inside a List, flow style, a document that does not parse) is not shown at all, and its yes is for once only. The Vault's mask
 * is applied on top by the caller: it knows only what is in the Vault.
 */

export type ShownFile = { readonly text: string; readonly changed: boolean } | { readonly hidden: true };

/** `kind: Secret`, `kind: SecretList`, `"kind": "Secret"`, in any spelling of the case. */
const KIND_SECRET = /["']?\bkind\b["']?\s*:\s*["']?[A-Za-z]*secret[A-Za-z]*["']?/iu;
const TOP_KIND_SECRET = /^kind\s*:\s*["']?Secret["']?\s*(#.*)?$/u;
const HIDDEN = (value: string): string => `(hidden, ${[...value].length} characters)`;

const SENSITIVE_KEYS = new Set(['data', 'stringData']);

function hideInJson(value: unknown): { value: unknown; ok: boolean } {
  if (Array.isArray(value)) {
    let ok = true;
    const out = value.map(item => {
      const inner = hideInJson(item);
      ok = ok && inner.ok;
      return inner.value;
    });
    return { value: out, ok };
  }
  if (value === null || typeof value !== 'object') return { value, ok: true };
  const record = value as Record<string, unknown>;
  const kind = typeof record.kind === 'string' ? record.kind : undefined;
  if (kind !== undefined && /secret/iu.test(kind)) {
    // A Secret itself: only a plain `Secret` is taken apart; any other kind that names one (SecretList) is not.
    if (kind !== 'Secret') return { value: undefined, ok: false };
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(record)) {
      if (SENSITIVE_KEYS.has(key) && inner !== null && typeof inner === 'object' && !Array.isArray(inner))
        out[key] = Object.fromEntries(Object.entries(inner).map(([name, each]) => [name, HIDDEN(String(each))]));
      else if (SENSITIVE_KEYS.has(key) && inner !== undefined && inner !== null) return { value: undefined, ok: false };
      else out[key] = inner;
    }
    return { value: out, ok: true };
  }
  let ok = true;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(record)) {
    const next = hideInJson(inner);
    ok = ok && next.ok;
    out[key] = next.value;
  }
  return { value: out, ok };
}

function hideInYamlDocument(lines: readonly string[]): { lines: string[]; ok: boolean } {
  const top = lines.some(line => TOP_KIND_SECRET.test(line));
  const nested = lines.some(line => /^\s+(-\s+)?["']?kind["']?\s*:/iu.test(line) && KIND_SECRET.test(line));
  const any = lines.some(line => KIND_SECRET.test(line));
  // A kind that names a Secret anywhere but at the top of a plain Secret document: not taken apart.
  if (nested || (any && !top)) return { lines: [], ok: false };
  if (!top) return { lines: [...lines], ok: true };
  const out: string[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] as string;
    const head = /^(data|stringData)\s*:\s*(.*)$/u.exec(line);
    if (head === null) {
      out.push(line);
      at += 1;
      continue;
    }
    // Flow style or a value on the key's own line: not taken apart.
    if ((head[2] ?? '').replace(/#.*$/u, '').trim() !== '') return { lines: [], ok: false };
    out.push(line);
    at += 1;
    let indent: string | undefined;
    while (at < lines.length) {
      const inner = lines[at] as string;
      if (inner.trim() === '' || inner.trim().startsWith('#')) {
        out.push(inner);
        at += 1;
        continue;
      }
      const lead = /^(\s+)\S/u.exec(inner)?.[1];
      if (lead === undefined) break;
      indent ??= lead;
      if (lead.length > indent.length) {
        // A continuation of a block scalar or a nested value: its words are values too.
        out.push(`${lead}${HIDDEN(inner.trim())}`);
        at += 1;
        continue;
      }
      const entry = /^(\s+)([^\s#][^:]*?)\s*:\s*(.*)$/u.exec(inner);
      if (entry === null) return { lines: [], ok: false };
      const value = (entry[3] ?? '').replace(/\s+#.*$/u, '').trim();
      if (value.startsWith('{') || value.startsWith('[')) return { lines: [], ok: false };
      const block = /^[|>][+-]?[0-9]?$/u.test(value);
      out.push(`${entry[1]}${entry[2]}: ${block ? value : HIDDEN(value.replace(/^["']|["']$/gu, ''))}`);
      at += 1;
    }
  }
  return { lines: out, ok: true };
}

/** The text as it may be shown, or that it may not be shown at all. */
export function shownFile(text: string): ShownFile {
  if (!KIND_SECRET.test(text) && !/\bsecret\b/iu.test(text)) return { text, changed: false };
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { hidden: true };
    }
    const result = hideInJson(parsed);
    if (!result.ok) return { hidden: true };
    const out = JSON.stringify(result.value, null, 2);
    return { text: out, changed: out !== JSON.stringify(parsed, null, 2) };
  }
  if (!KIND_SECRET.test(text)) return { text, changed: false };
  const out: string[] = [];
  let doc: string[] = [];
  const flush = (): boolean => {
    const result = hideInYamlDocument(doc);
    if (!result.ok) return false;
    out.push(...result.lines);
    doc = [];
    return true;
  };
  for (const line of text.split('\n')) {
    if (/^---(\s|$)/u.test(line)) {
      if (!flush()) return { hidden: true };
      out.push(line);
    } else doc.push(line);
  }
  if (!flush()) return { hidden: true };
  const shown = out.join('\n');
  return { text: shown, changed: shown !== text };
}
