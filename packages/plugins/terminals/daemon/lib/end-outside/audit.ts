/**
 * What the Security log says about an end request, in one place. Names, ids and counts only: never the reason a ferret gave, a
 * command line or a path. Per act there are two kinds of line: one written BEFORE anything is raised or ended (who did what, with
 * `auditNow`, so nothing ends without a line), and one with the counts after.
 */
import type { AuditActor, AuditDraft } from '@ferretry/core-gate/contract';
import type { CallContext } from '@ferretry/kernel/contract';
import { AUDIT } from '../../../contract/index.ts';

/** Who the log says did it: from the credential admission derived, never from the request. A ferret's own token reads as `host`. */
export function actorOf(call: CallContext): AuditActor {
  const credential = (call as { credential?: { tokenClass: string; principal?: { holder: string } } }).credential;
  if (credential === undefined) return { kind: 'anonymous' };
  if (credential.tokenClass === 'device' && credential.principal !== undefined)
    return { kind: 'device', deviceId: auditText(credential.principal.holder) };
  return credential.tokenClass === 'warden' ? { kind: 'warden' } : { kind: 'host' };
}

/** One audit text is one line with no control or format character, at most 160 characters. */
const auditText = (value: string): string =>
  [...value]
    .filter(character => !/[\p{Cc}\p{Cf}]/u.test(character))
    .join('')
    .slice(0, 160);

type Detail = Readonly<Record<string, string | number | boolean>>;

const draft = (
  event: AuditDraft['event'],
  actor: AuditActor,
  ferret: string,
  outcome: AuditDraft['outcome'],
  detail: Detail,
): AuditDraft => ({
  event,
  actor,
  subject: auditText(ferret) || 'unknown',
  outcome,
  detail,
});

/** Ids split into lines of at most 160 characters, never in the middle of an id: every id is in the log, none is cut or only counted. */
const idLines = (ids: readonly string[]): readonly string[] => {
  if (ids.length === 0) return ['none'];
  const lines: string[] = [];
  let line = '';
  for (const id of ids) {
    const next = line === '' ? id : `${line}, ${id}`;
    if (next.length > 160 && line !== '') {
      lines.push(line);
      line = id;
    } else line = next;
  }
  lines.push(line);
  return lines;
};

/** The distinct short program names of the rows, as one line (at most 160 characters). */
const programsLine = (programs: readonly string[]): string =>
  auditText([...new Set(programs)].sort().join(', ')) || 'none';

/**
 * A ferret asks (written before the Request is raised). Gate's actor has no kind for a ferret (its own token reads as `host`, the same
 * word as the person at the machine), so the line says `by: ferret` itself.
 */
export const askedDraft = (
  actor: AuditActor,
  ferret: string,
  rows: number,
  programs: readonly string[],
  needs: string,
): AuditDraft =>
  draft(AUDIT.endOutsideAsked, actor, ferret, 'succeeded', {
    by: 'ferret',
    rows,
    programs: programsLine(programs),
    needs,
  });

/** The second line of an ask that did not come to a card (the Request could not be raised): the first line said "succeeded". */
export const askFailedDraft = (actor: AuditActor, ferret: string): AuditDraft =>
  draft(AUDIT.endOutsideAsked, actor, ferret, 'failed', { by: 'ferret', why: 'not-raised' });

/** A request that was refused whole, and why. */
export const askRefusedDraft = (actor: AuditActor, ferret: string, why: string): AuditDraft =>
  draft(AUDIT.endOutsideAsked, actor, ferret, 'refused', { by: 'ferret', why });

/** The person's answer, written BEFORE a yes is consumed and before anything ends. */
export const answeredDraft = (
  actor: AuditActor,
  ferret: string,
  answer: 'yes' | 'no',
  route: string,
  ask: string,
  rows: number,
  programs: readonly string[],
): AuditDraft =>
  draft(AUDIT.endOutsideAnswered, actor, ferret, 'succeeded', {
    answer,
    route,
    ask,
    rows,
    programs: programsLine(programs),
  });

/**
 * A pass given: written BEFORE it takes effect. WHO was given leave to end whom must be found in the log: the ids of the named ferrets
 * (ids are allowed; they are not words of the ferret) are all in it, and when they do not fit one line the rest follow in more lines
 * of the same event (`part` of `parts`), never counted or cut.
 */
export const passGivenDrafts = (
  actor: AuditActor,
  ferret: string,
  request: { readonly until: string; readonly otherFerrets: boolean; readonly named: readonly string[] },
): readonly AuditDraft[] => {
  const lines = idLines(request.named);
  return lines.map((namedIds, index) =>
    draft(AUDIT.cleanUpGiven, actor, ferret, 'succeeded', {
      until: auditText(request.until),
      otherFerrets: request.otherFerrets,
      named: request.named.length,
      namedIds,
      part: index + 1,
      parts: lines.length,
    }),
  );
};

/** The second line of a pass that was not set after its first line said "succeeded" (past, or changed meanwhile). */
export const passNotGivenDraft = (actor: AuditActor, ferret: string, why: string): AuditDraft =>
  draft(AUDIT.cleanUpGiven, actor, ferret, 'refused', { why });

/** A pass taken back (a narrowing: never held up by the log). */
export const passTakenBackDraft = (actor: AuditActor, ferret: string): AuditDraft =>
  draft(AUDIT.cleanUpTakenBack, actor, ferret, 'succeeded', {});

/** A pass used (by the ferret, which asked): written BEFORE the first signal of a request. */
export const passUsedDraft = (
  actor: AuditActor,
  ferret: string,
  rows: number,
  programs: readonly string[],
): AuditDraft =>
  draft(AUDIT.cleanUpUsed, actor, ferret, 'succeeded', { by: 'ferret', rows, programs: programsLine(programs) });

/** What a yes came to, after it ended (counts only). */
export const endedDraft = (
  actor: AuditActor,
  ferret: string,
  ask: string,
  counts: { readonly ended: number; readonly gone: number; readonly changed: number; readonly left: number },
  outcome: AuditDraft['outcome'] = 'succeeded',
): AuditDraft => draft(AUDIT.endOutsideEnded, actor, ferret, outcome, { ask, ...counts });
