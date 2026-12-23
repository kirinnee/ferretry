// Secret masking for every tool's output. The agent process holds the provider key in its own environment (it must, to
// call the provider), and a tool can read it (`/proc/$PPID/environ`, a file, a grep). So the VALUE of every variable
// that is kept from bash is replaced with `[redacted:NAME]` before any output is returned, journalled or spilled.
// This stops ACCIDENTAL leaks only: a model that wants the key can still encode it (base64, split). See
// docs/ferretry-harness.md › Declared gaps.
import type { StrictToolContext } from './types';

/** Variable names that look like credentials; never handed to bash and always masked. */
const SECRET_NAME = /(API_?KEY|_KEY$|^KEY$|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;
/**
 * The ferret's OWN credential, under both names the client reads: KEPT in bash's environment whoever else names it a secret, because
 * a client without it is no ferret at all. The VALUE is masked in every output (an `env` call would otherwise journal it). The
 * owner's `FY_TOKEN` is not here: it never reaches a command.
 */
const KEPT_IN_SHELL: ReadonlySet<string> = new Set(['FY_SESSION_TOKEN', 'FY_SESSION_BOARD_CAPABILITY']);
/** A value shorter than this is not masked: it would redact ordinary words and prove nothing. */
const MIN_LENGTH = 8;

type Named = Pick<StrictToolContext, 'secretEnvNames'>;
type Sources = Pick<StrictToolContext, 'shellEnv' | 'maskEnv' | 'secretEnvNames'>;

export const isSecretName = (name: string, ctx: Named): boolean =>
  SECRET_NAME.test(name) || (ctx.secretEnvNames ?? []).includes(name);

/** Whether bash's environment omits the variable: a named secret or a credential-looking name, except the ferret's own credential. */
export const isDroppedFromShell = (name: string, ctx: Named): boolean =>
  !KEPT_IN_SHELL.has(name) && isSecretName(name, ctx);

interface Span {
  readonly start: number;
  readonly end: number;
  readonly name: string;
}

/** A stream of text chunks to mask: a secret split across two chunks is still caught. */
interface StreamMask {
  push(chunk: string): string;
  flush(): string;
}

export interface Masker {
  apply(text: string): string;
  stream(): StreamMask;
}

/** [value, name] of every dropped variable in the agent's own environment or the host's named one, longest first. */
function entries(ctx: Sources): ReadonlyArray<readonly [string, string]> {
  const found = new Map<string, string>();
  for (const source of [ctx.maskEnv ?? {}, ctx.shellEnv ?? {}, process.env]) {
    for (const [name, value] of Object.entries(source)) {
      if (value !== undefined && value.length >= MIN_LENGTH && isSecretName(name, ctx) && !found.has(value)) {
        found.set(value, name);
      }
    }
  }
  return [...found].sort((a, b) => b[0].length - a[0].length);
}

function spans(text: string, list: ReadonlyArray<readonly [string, string]>): Span[] {
  const all: Span[] = [];
  for (const [value, name] of list) {
    for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) {
      all.push({ start: at, end: at + value.length, name });
    }
  }
  all.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Span[] = [];
  let last = 0;
  for (const span of all) {
    if (span.start < last) continue;
    kept.push(span);
    last = span.end;
  }
  return kept;
}

function render(text: string, list: ReadonlyArray<readonly [string, string]>): string {
  let out = '';
  let from = 0;
  for (const span of spans(text, list)) {
    out += `${text.slice(from, span.start)}[redacted:${span.name}]`;
    from = span.end;
  }
  return out + text.slice(from);
}

/** One masker for a tool set. The environment is read on every use, so a key set after start-up is covered too. */
export function createMasker(ctx: Sources): Masker {
  return {
    apply: text => render(text, entries(ctx)),
    stream() {
      const list = entries(ctx);
      const keep = list.length > 0 ? (list[0] as readonly [string, string])[0].length - 1 : 0;
      let carry = '';
      return {
        push(chunk) {
          const buf = carry + chunk;
          let cut = Math.max(0, buf.length - keep);
          for (const span of spans(buf, list)) if (span.start < cut && span.end > cut) cut = span.start;
          carry = buf.slice(cut);
          return render(buf.slice(0, cut), list);
        },
        flush() {
          const rest = render(carry, list);
          carry = '';
          return rest;
        },
      };
    },
  };
}
