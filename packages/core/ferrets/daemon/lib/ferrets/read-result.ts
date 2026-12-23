import { ApiError, type Redaction } from '@ferretry/kernel/contract';
import { type FerretResultRead, type FerretSummary, RESULT_READ_LIMIT } from '../../../contract/index.ts';
import { DEFAULT_COMPLETION_SUMMARY } from '../session/signal/policy.ts';

/** Why a finished ferret's words are not handed back when its `summary.md` is missing or cannot be read. */
export const RESULT_UNREAD = 'the ferret finished, but its summary could not be read';

/** Why a finished ferret's words are withheld: masking them failed, so they are not handed back unchecked. */
export const RESULT_UNCHECKED = 'the result could not be checked for secrets, so it is withheld';

/** What a reader sees where the words were cut: how much is missing, and who can supply it. */
const cutSentence = (missing: number): string =>
  `\n[cut: ${missing.toLocaleString('en-US')} more characters; ask the ferret for the rest]`;

/** The first `RESULT_READ_LIMIT` characters, never ending inside a surrogate pair. */
function cutAtLimit(text: string): string {
  const end = text.charCodeAt(RESULT_READ_LIMIT - 1);
  const splits = end >= 0xd800 && end <= 0xdbff;
  return text.slice(0, splits ? RESULT_READ_LIMIT - 1 : RESULT_READ_LIMIT);
}

export interface ResultReadDeps {
  /** The ferret's summary, live or archived (a read never brings an archived ferret back); `undefined` when there is none. */
  readonly ferret: (ferret: FerretSummary['id']) => Promise<FerretSummary | undefined>;
  /** `summary.md` as the ferret wrote it, NOT masked; `undefined` when it is not there; rejects when it cannot be read. */
  readonly summary: (ferret: FerretSummary['id']) => Promise<string | undefined>;
  readonly redaction: Pick<Redaction, 'read'>;
}

/**
 * What a ferret reported when it finished, for `GET /v1/ferrets/:ferretId/result`. The text is masked WHOLE inside ONE
 * `Redaction.read`, then cut to {@link RESULT_READ_LIMIT}: a secret that straddles the cut is never half shown. A masking
 * that fails is a 503 with no text at all. The default sentence a `signal done` with no message writes is not a result.
 * Reads only: nothing is written and no ferret is brought back.
 */
export async function readResult(deps: ResultReadDeps, id: FerretSummary['id']): Promise<FerretResultRead | undefined> {
  const ferret = await deps.ferret(id);
  if (ferret === undefined) return undefined;
  // Stopped ON ITS OWN WORD: one the owner stopped, or a revived one, has no report even if an old summary.md is there.
  const finished = ferret.state === 'stopped' && ferret.finishedAt !== undefined;
  const base = { id: ferret.id, state: ferret.state, finished };
  if (!finished) return base;
  const stated = ferret.finishedAt === undefined ? {} : { finishedAt: ferret.finishedAt };
  // A done always writes the file: one that is missing or unreadable here is a read that failed, not a ferret with nothing to say.
  const written = await deps.summary(id).catch(() => undefined);
  if (written === undefined) throw new ApiError(503, RESULT_UNREAD, 'result_unreadable');
  if (written === DEFAULT_COMPLETION_SUMMARY) return { ...base, ...stated };
  const words = written.replace(/\n$/u, '');
  let masked: string;
  try {
    masked = await deps.redaction.read(async scope =>
      scope.textAsync === undefined ? scope.text(words) : await scope.textAsync(words),
    );
  } catch {
    throw new ApiError(503, RESULT_UNCHECKED, 'redaction_unavailable');
  }
  if (masked.length <= RESULT_READ_LIMIT) return { ...base, ...stated, summary: masked };
  const kept = cutAtLimit(masked);
  return { ...base, ...stated, summary: `${kept}${cutSentence(masked.length - kept.length)}`, cut: true };
}
