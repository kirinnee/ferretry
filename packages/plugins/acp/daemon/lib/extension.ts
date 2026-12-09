import type { AcpExtensionMethod, RpcFailure } from '../../contract/index.ts';
import { codeLabel } from './codec.ts';

/** Why a request to the agent got no result, as the child reports it (structurally the child adapter's own failure). */
type ChildFailure =
  | { readonly kind: 'error'; readonly code: number }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'exited' }
  | { readonly kind: 'busy' };

/** The most a caller may wait for an extension request's answer, and the least. */
export const MAX_EXTENSION_DEADLINE_MS = 120_000;
const MIN_EXTENSION_DEADLINE_MS = 1;
/**
 * The tool call id an agent gives an ask it makes FOR an extension request (an MCP App's call, `_ferretry/app_call`): the runner ends
 * that ask when the request ends. A convention of the harness that sends them (its `app-call.ts`), not a secret: nothing hangs on it
 * but the ask's lifetime.
 */
export const EXTENSION_ASK_PREFIX = 'app_call_';

/** The most of one extension request's params, and of its answer, as JSON text: a caller and an agent both pick these. */
export const MAX_EXTENSION_PARAMS_BYTES = 1024 * 1024;
export const MAX_EXTENSION_RESULT_BYTES = 4 * 1024 * 1024;

const METHOD = /^_ferretry\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}(?:\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}){0,3}$/u;

/** The ONE sentence of each refusal: fixed words, never the agent's, never a value of the request. */
const refusal = (code: number, message: string): RpcFailure => ({ code, message });
export const NO_AGENT = refusal(-32000, 'the ferret has no live agent');
export const BAD_METHOD = refusal(-32601, 'an extension method must be named _ferretry/<name>');
export const TOO_LARGE = refusal(-32602, 'the request is too large to send');
export const ANSWER_TOO_LARGE = refusal(-32603, 'the agent answered with more than may be kept');
export const UNMASKABLE = refusal(-32603, 'the answer could not be checked for secrets and was dropped');

/** Whether `method` is an extension method (the namespace is closed: a standard ACP method is never sent through the API). */
export const isExtensionMethod = (method: string): method is AcpExtensionMethod => METHOD.test(method);

export const clampDeadline = (ms: number): number =>
  Number.isFinite(ms)
    ? Math.min(MAX_EXTENSION_DEADLINE_MS, Math.max(MIN_EXTENSION_DEADLINE_MS, Math.floor(ms)))
    : MAX_EXTENSION_DEADLINE_MS;

/** The text of a JSON value's size check, or `undefined` for one that cannot be written as JSON. */
export const jsonText = (value: unknown): string | undefined => {
  try {
    return value === undefined ? 'null' : JSON.stringify(value);
  } catch {
    return undefined;
  }
};

/** Why an extension request got no answer, in the fixed words of its kind: the agent's own message is never passed on. */
export function failureOf(failure: ChildFailure): RpcFailure {
  switch (failure.kind) {
    case 'error':
      // An agent picks its own numbers: only a code the protocol defines is passed on.
      return refusal(
        codeLabel(failure.code) === 'other' ? -32603 : failure.code,
        `the agent answered with an error (${codeLabel(failure.code)})`,
      );
    case 'timeout':
      return refusal(-32001, 'the agent did not answer in time');
    case 'exited':
      return refusal(-32002, 'the agent ended before it answered');
    case 'busy':
      return refusal(-32003, 'the agent has too many requests waiting');
  }
}
