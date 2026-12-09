// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (invalid_arguments, tool_bash) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript, railway result instead of returning the message.

const DEFAULT_TIMEOUT_S = 120;
const MIN_TIMEOUT_S = 1;
const MAX_TIMEOUT_S = 86_400;

export type BashArgs =
  | { readonly ok: true; readonly command: string; readonly timeoutS: number }
  | { readonly ok: false; readonly message: string };

function pythonInt(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }
  return null;
}

/** Why a call cannot run as given (the model reads the sentence), else null. */
export function invalidArguments(name: string, args: unknown): string | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args))
    return `${name}: arguments must be a JSON object; nothing was run`;
  const record = args as Record<string, unknown>;
  if (name === 'bash' && typeof record.command !== 'string') {
    return `bash: missing or invalid argument(s) command; nothing was run. Received: ${JSON.stringify(args).slice(0, 500)}`;
  }
  const t = name === 'bash' ? record.timeout_s : undefined;
  if (
    t !== undefined &&
    t !== null &&
    !(typeof t === 'number' || (typeof t === 'string' && /^[0-9]+$/.test(t.trim())))
  ) {
    return 'bash: timeout_s must be a number of seconds; nothing was run';
  }
  return null;
}

/** The command and the validated timeout of one bash call. */
export function parseBashArgs(
  args: Readonly<Record<string, unknown>>,
  defaultTimeoutS: number = DEFAULT_TIMEOUT_S,
): BashArgs {
  const command = String(args.command ?? '');
  const raw =
    args.timeout_s !== undefined && args.timeout_s !== null ? args.timeout_s : defaultTimeoutS || DEFAULT_TIMEOUT_S;
  const timeoutS = pythonInt(raw);
  if (timeoutS === null) {
    return {
      ok: false,
      message: `bash: timeout_s must be a number of seconds, got ${JSON.stringify(raw).slice(0, 200)}; the command was not run`,
    };
  }
  if (timeoutS < MIN_TIMEOUT_S || timeoutS > MAX_TIMEOUT_S) {
    return {
      ok: false,
      message: `bash: timeout_s must be between ${MIN_TIMEOUT_S} and ${MAX_TIMEOUT_S} seconds, got ${timeoutS}; the command was not run`,
    };
  }
  return { ok: true, command, timeoutS };
}
