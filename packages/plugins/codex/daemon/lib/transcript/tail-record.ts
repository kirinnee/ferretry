import { type HarnessTailRecord, LOGIN_ENDED_CODE } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import type { TranscriptEvent } from './types.ts';

/** The most of a usage-limit sentence a tail record carries. */
const NOTICE_MAX = 200;

/**
 * The sentences that open a Codex turn-failure message when its login is dead. Anchored at the START of the first line, so
 * an error that merely quotes one mid-text is nothing. Wording: the first four are Codex 0.170.0's own refresh-failure
 * strings (MEASURED in its binary, not yet seen in a rollout on this box); the 401 forms are what a dead or missing
 * credential wrote in real rollouts (MEASURED: `unexpected status 401 Unauthorized: Missing bearer or basic authentication`).
 * The JSON form is the shape Codex wrote for a 400 body (MEASURED) with a 401 status (GUESSED).
 */
const LOGIN_ENDED_OPENINGS: readonly RegExp[] = [
  /^your access token could not be refreshed\b/iu,
  /^your authentication session could not be refreshed automatically\b/iu,
  /^codex account has no refresh token; sign in again/iu,
  /^unexpected status 401\b/iu,
  /^\{"type":"error","status":401\b/iu,
];

/** Codex's own `CodexErrorInfo` variant for a refused credential (read in its binary). */
const UNAUTHORIZED_CODE = 'unauthorized';

/**
 * Whether a turn failure says the login ended. Only an `error` event reaches here (a failed turn's own record), never a
 * message, a reasoning step or a tool's output, so an agent quoting the sentence is never read. A quota failure is never
 * a dead login. Pure; `firstLine` is the masked first line of the failure's message.
 */
export function loginEndedError(code: string | undefined, firstLine: string): boolean {
  if (code === 'usage_limit_exceeded') return false;
  if (code?.toLowerCase() === UNAUTHORIZED_CODE) return true;
  return LOGIN_ENDED_OPENINGS.some(opening => opening.test(firstLine));
}

/**
 * The records of a window cut from the end of a file, with the turn marked as at work when the window cannot say where
 * the turn stands. A cut window drops its first line (the end of a record whose start is outside it), and what that cut
 * record was is unknown: a screenshot, a big function_call_output, a final message. So unless a message from the user or
 * the agent, a piece of work or a turn boundary is read whole in the window, the turn is at work (never "no records":
 * one idle-looking frame then cannot end it). Records that say nothing of the turn (a `token_count`, a compaction, an
 * error, a developer or system note) or an unfinished last line after the cut one change nothing: only a record that
 * says where the turn stands decides, and that is the set the turn fold itself reads (it skips developer and system
 * notes), so a window the fold would read as no phase is never left unmarked. Pure.
 */
export function markCutWindow(records: readonly HarnessTailRecord[], partial: boolean): readonly HarnessTailRecord[] {
  if (!partial) return records;
  if (records.some(decidesTurn)) return records;
  return [...records, { kind: 'work' }];
}

/** A record the turn fold reads for where the turn stands: not a developer or system note, which it skips. */
function decidesTurn(record: HarnessTailRecord): boolean {
  if (record.kind === 'message') return record.role === 'user' || record.role === 'assistant';
  return record.kind === 'work' || record.kind === 'turn';
}

/**
 * One parsed rollout event as the record the turn watch and the live readout read (`HarnessTailRecord`): kinds, roles,
 * instants and counts. NO text leaves this function except the first line of a turn failure (a `notice`), which
 * `mask` has seen WHOLE before the line is taken and cut: a vault value that crosses the cut would otherwise survive as a
 * prefix. Settings carry only ids and enum words (the served model, the effort, the tier). Attachments are dropped.
 */
export function tailRecordOf(event: TranscriptEvent, mask: (text: string) => string): HarnessTailRecord | undefined {
  const at = event.timestamp === undefined ? {} : { at: event.timestamp as Instant };
  switch (event.kind) {
    case 'message':
      return {
        kind: 'message',
        role: event.role === 'tool' ? 'system' : event.role,
        ...at,
        ...(event.inputSource === undefined ? {} : { inputSource: event.inputSource }),
      };
    case 'reasoning':
    case 'tool-call':
    case 'tool-result':
      return { kind: 'work', ...at };
    case 'turn':
      return { kind: 'turn', state: event.state, ...at };
    case 'usage':
      return {
        kind: 'usage',
        ...at,
        ...(event.messageId === undefined ? {} : { call: event.messageId }),
        ...(event.usage.inputTokens === undefined ? {} : { inputTokens: event.usage.inputTokens }),
        ...(event.usage.outputTokens === undefined ? {} : { outputTokens: event.usage.outputTokens }),
        ...(event.usage.cachedInputTokens === undefined ? {} : { cachedInputTokens: event.usage.cachedInputTokens }),
        ...(event.usage.cacheCreationInputTokens === undefined
          ? {}
          : { cacheCreationInputTokens: event.usage.cacheCreationInputTokens }),
        ...(event.usage.contextTokens === undefined ? {} : { contextTokens: event.usage.contextTokens }),
        ...(event.usage.model === undefined ? {} : { model: event.usage.model }),
      };
    case 'settings':
      return {
        kind: 'settings',
        ...at,
        ...(event.settings.model === undefined ? {} : { model: event.settings.model }),
        ...(event.settings.reasoningEffort === undefined ? {} : { reasoningEffort: event.settings.reasoningEffort }),
        ...(event.settings.serviceTier === undefined ? {} : { serviceTier: event.settings.serviceTier }),
      };
    case 'compaction':
      return {
        kind: 'compaction',
        ...at,
        ...(event.trigger === undefined ? {} : { trigger: event.trigger }),
        ...(event.tokensBefore === undefined ? {} : { tokensBefore: event.tokensBefore }),
        ...(event.tokensAfter === undefined ? {} : { tokensAfter: event.tokensAfter }),
      };
    case 'error': {
      const firstLine = mask(event.error.message).split('\n')[0]?.trim() ?? '';
      const notice = firstLine.slice(0, NOTICE_MAX);
      const code = loginEndedError(event.error.code, firstLine) ? LOGIN_ENDED_CODE : event.error.code;
      return {
        kind: 'error',
        ...at,
        ...(code === undefined ? {} : { code }),
        ...(notice === undefined || notice === '' ? {} : { notice }),
      };
    }
    default:
      return undefined;
  }
}
