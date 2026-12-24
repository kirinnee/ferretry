// The benchmark matrix (PLAN §2, PR Z): {free, strict} × {five login kinds}. Pure data and pure functions.
const MODES = ['free', 'strict'] as const;
type Mode = (typeof MODES)[number];

/** The five login kinds the plan names. `chatgpt` joins only if the owner answers PLAN §5 Q1 yes. */
const LOGIN_KINDS = ['anthropic-api', 'openai-api', 'deepseek-api', 'glm-endpoint', 'minimax-api'] as const;
export type LoginKind = (typeof LOGIN_KINDS)[number];

export interface Cell {
  readonly mode: Mode;
  readonly kind: LoginKind;
}

export const cellId = (cell: Cell): string => `${cell.mode}/${cell.kind}`;

export const fullMatrix = (): readonly Cell[] => MODES.flatMap(mode => LOGIN_KINDS.map(kind => ({ mode, kind })));

/**
 * The real matrix runs only when FY_REALWORLD=1, and each login kind only when the owner NAMED a runtime for it:
 * `FY_BENCH_RUNTIMES="anthropic-api=claude-team1,deepseek-api=ds-key"` (personal logins only). The value is a runtime
 * NAME; no credential ever passes through here.
 */
export function parseRuntimes(raw: string | undefined): ReadonlyMap<LoginKind, string> {
  const named = new Map<LoginKind, string>();
  for (const part of (raw ?? '').split(',')) {
    const [kind, runtime] = part.split('=').map(piece => piece.trim());
    if (kind === undefined || runtime === undefined || runtime === '') continue;
    const known = LOGIN_KINDS.find(candidate => candidate === kind);
    if (known !== undefined) named.set(known, runtime);
  }
  return named;
}

export interface Selection {
  readonly cells: readonly Cell[];
  readonly skipped: readonly { readonly cell: Cell; readonly reason: string }[];
}

export function select(env: Readonly<Record<string, string | undefined>>, fake: boolean): Selection {
  if (fake) return { cells: fullMatrix().map(cell => cell), skipped: [] };
  if (env.FY_REALWORLD !== '1')
    return { cells: [], skipped: fullMatrix().map(cell => ({ cell, reason: 'FY_REALWORLD is not 1' })) };
  const runtimes = parseRuntimes(env.FY_BENCH_RUNTIMES);
  const cells: Cell[] = [];
  const skipped: { cell: Cell; reason: string }[] = [];
  for (const cell of fullMatrix())
    if (runtimes.has(cell.kind)) cells.push(cell);
    else skipped.push({ cell, reason: `no runtime named for ${cell.kind} in FY_BENCH_RUNTIMES` });
  return { cells, skipped };
}
