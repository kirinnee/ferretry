import { codeBoxScore, type InputTargetFacts, isCodeBox } from '../../../contract/index.ts';
import { digestValue } from './digest.ts';

/**
 * WHEN A CHANGED TARGET IS STILL THE SAME TARGET (docs/input-requests.md, "When the target changes").
 *
 * The card binds to EVERYTHING the daemon saw (`digestFacts`), so any change at all refuses the write. Most
 * changes are not a different target: a 2FA page re-renders its code input as a new node, a countdown moves the
 * box, a toast covers it for a moment, a reload makes a new document; a terminal redraws the same password prompt
 * a row lower. For those the daemon looks again and REDRAWS the card — a new picture, digest and risk — and the
 * owner sends again. Nothing is typed by a re-bind: the owner always approves the target the value goes into.
 *
 * The BINDING is the part of the facts that names the target itself. Two sightings with the same binding are the
 * same target; anything outside it may change:
 *
 * - a page: the same page (its id), origin and transport security, and every field in the same order with the same
 *   frame origin, tag and attributes (`type`, `name`, `id`, `autocomplete`, `inputmode`) — so a password field that
 *   became a text field, a field that moved to another site's frame, or a page on another origin is never re-bound.
 *   Its node, frame id, box, cover, document and challenge may change. Every field must be visible.
 * - a terminal: the same pane, the same program (pid, process group, name and argv), the same echo, the same prompt
 *   line, the same PROVED program (or the same lack of one), whether every process of the group is one known to ask
 *   for a secret and whether every one runs setuid root. Only the cursor row may change.
 * - the secret store: the same name at the same scope. Whether it already holds a value may change; the card's risk says so.
 *
 * Keyed like every digest here (`digest.ts`): it is compared, never shown.
 */
export function bindingOf(facts: InputTargetFacts): string {
  if (facts.kind === 'page')
    return digestValue({
      kind: facts.kind,
      pageId: facts.pageId,
      origin: facts.origin,
      secure: facts.secure,
      fields: facts.fields.map(field => ({
        fieldId: field.fieldId,
        frameOrigin: field.frameOrigin,
        field: withoutProofFacts(field.field),
      })),
    });
  if (facts.kind === 'terminal')
    return digestValue({
      kind: facts.kind,
      paneProof: facts.paneProof,
      foreground: facts.foreground,
      echo: facts.echo,
      promptLineDigest: facts.promptLineDigest,
      program: facts.program ?? null,
      recognisedConsumer: facts.recognisedConsumer,
      trustedProgram: facts.trustedProgram === true,
    });
  if (facts.kind === 'secrets') return digestValue(facts);
  return digestValue({
    kind: facts.kind,
    name: facts.name,
    scope: facts.scope ?? null,
    scopeId: facts.scopeId ?? null,
  });
}

type FieldAttributes = Extract<InputTargetFacts, { readonly kind: 'page' }>['fields'][number]['field'];

/**
 * The attributes that NAME a field. Its label and its form (id, name, action) are what it is PROVED by (`replacedAsShown`)
 * and what the card classifies it by, not what names it: a change in them is a redraw for the owner, never a refusal.
 */
function withoutProofFacts(
  field: FieldAttributes,
): Omit<
  FieldAttributes,
  'label' | 'formId' | 'formName' | 'formAction' | 'formActionDigest' | 'formActionOriginDigest'
> {
  const {
    label: _label,
    formId: _id,
    formName: _name,
    formAction: _action,
    formActionDigest: _digest,
    formActionOriginDigest: _originDigest,
    ...named
  } = field;
  return named;
}

/** Where each field of a page sends what is typed, as an origin: what a card must say when it moved after the owner was asked. */
export function actionOriginsOf(facts: InputTargetFacts): string {
  if (facts.kind !== 'page') return '';
  return facts.fields
    .map(({ field }) => {
      if (field.formActionOriginDigest !== undefined) return field.formActionOriginDigest;
      try {
        return field.formAction === undefined ? '' : new URL(field.formAction).origin;
      } catch {
        return field.formAction ?? '';
      }
    })
    .join(' ');
}

/** Every fact of two fields' attributes agrees, one present on one side only included. */
function sameFieldFacts(left: FieldAttributes, right: FieldAttributes): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)] as (keyof FieldAttributes)[]);
  return [...keys].every(key => left[key] === right[key]);
}

/** What was seen now may take the card's place: the same binding, and on a page every field visible to the owner. */
export function mayRebind(binding: string, facts: InputTargetFacts): boolean {
  if (bindingOf(facts) !== binding) return false;
  return facts.kind !== 'page' || facts.fields.every(field => field.visible);
}

/** How far a field's box may have moved or grown, per axis in pixels, and still be the field the owner was shown. */
export const REPLACED_FIELD_TOLERANCE_PX = 32;

/**
 * Whether a page's field the card showed was re-rendered as ONE element that is provably the same field, so the value is
 * typed into it at once instead of the owner being asked to send again (a React-style page replaces its input as the
 * owner reads the card). It is the strictest reading of "the same target":
 *
 * - the SAME binding (`mayRebind`: page, origin, security, every field's frame origin, tag and attributes, all visible);
 * - the SAME document (a navigation makes another, however alike its fields look) and the same frame for every field;
 * - for every field the SAME DevTools frame and the SAME document in it (a field moved into a same-origin sibling frame, or
 *   a frame whose document was replaced, is another field), and nothing about it unreadable: a fact that was not read is
 *   never proved;
 * - every fact the browser read about the field the same: its attributes, its page label, the form that owns it and where
 *   that form sends what is typed (a form re-pointed at another action receives the value elsewhere);
 * - no challenge that was not there before, and no field that is covered now but was not;
 * - every field NEAR where it was: its box's origin and its size each within {@link REPLACED_FIELD_TOLERANCE_PX}.
 *
 * Look-alikes never get here: the browser's re-find marks them `ambiguous`, which the caller redraws and never types.
 * Anything this refuses is redrawn for the owner, so a wrong guess costs a second send and never a value in the wrong element.
 */
export function replacedAsShown(binding: string, shown: InputTargetFacts | undefined, now: InputTargetFacts): boolean {
  if (shown?.kind !== 'page' || now.kind !== 'page' || !mayRebind(binding, now)) return false;
  if (shown.pageId !== now.pageId || shown.navigationId !== now.navigationId) return false;
  if (JSON.stringify(shown.challenge ?? null) !== JSON.stringify(now.challenge ?? null)) return false;
  if (shown.fields.length !== now.fields.length) return false;
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= REPLACED_FIELD_TOLERANCE_PX;
  return shown.fields.every((field, index) => {
    const next = now.fields[index];
    return (
      next !== undefined &&
      next.fieldId === field.fieldId &&
      next.frameId === field.frameId &&
      field.ownerFrame !== undefined &&
      field.ownerLoader !== undefined &&
      next.ownerFrame === field.ownerFrame &&
      next.ownerLoader === field.ownerLoader &&
      field.unread !== true &&
      next.unread !== true &&
      sameFieldFacts(field.field, next.field) &&
      (next.covered !== true || field.covered === true) &&
      near(next.box.x, field.box.x) &&
      near(next.box.y, field.box.y) &&
      near(next.box.w, field.box.w) &&
      near(next.box.h, field.box.h)
    );
  });
}

/** Where a field's form sends what is typed, as an origin as written (`''` for none). */
function formOriginOf(field: FieldAttributes | undefined): string {
  try {
    return field?.formAction === undefined ? '' : new URL(field.formAction).origin;
  } catch {
    return field?.formAction ?? '';
  }
}

/** What the Vault knows about how the page a code card waits on got to where it is now. */
export interface SignInProof {
  /** Who moved the page since the card was raised (`InputRequestService.pageMovedBy`); `undefined` while it has not moved. */
  readonly movedBy: 'site' | 'ferret' | undefined;
}

/**
 * Whether a code box found on a redrawn page is the box of THE SAME SIGN-IN the owner was asked about, so the code is
 * typed at once on the same approval (docs/input-requests.md, "When the target changes"). It replaces "the same document,
 * within 32 px" for a code card: where the box is, and which document it is in, no longer matter; what it is FOR does.
 *
 * - the SAME sign-in: the same tab, the exact same origin (a look-alike host is another site), https, and a form that sends
 *   what is typed to the same origin as before (a code typed into a form re-pointed elsewhere would be spent elsewhere);
 * - the SAME step: every field is, by what it is for (`codeBoxScore`), a code box, not a password or a plain field, in the
 *   page's own frame (the same DevTools frame as shown), visible, uncovered and fully read, and no challenge came up;
 * - only the SITE moved the page: a move the ferret made, or that cannot be told apart from one, is never re-found. The
 *   ferret cannot move the tab while the card waits (the tab is frozen), so this refuses what it did before the card.
 *
 * `now` is ONE candidate per field: the browser's re-find marks several equally good boxes `ambiguous` and the caller never
 * gets here. Anything refused is redrawn or stopped by the caller, so a wrong guess costs a second send, never a wrong box.
 */
export function sameSignIn(shown: InputTargetFacts | undefined, now: InputTargetFacts, proof: SignInProof): boolean {
  if (shown?.kind !== 'page' || now.kind !== 'page' || proof.movedBy === 'ferret') return false;
  if (!shown.secure || !now.secure || shown.origin !== now.origin || shown.pageId !== now.pageId) return false;
  if (JSON.stringify(shown.challenge ?? null) !== JSON.stringify(now.challenge ?? null)) return false;
  if (actionOriginsOf(shown) !== actionOriginsOf(now) || shown.fields.length !== now.fields.length) return false;
  // The destination is also compared as written, so a fingerprint that cannot tell two origins apart never lets one pass.
  if (shown.fields.some((field, at) => formOriginOf(field.field) !== formOriginOf(now.fields[at]?.field))) return false;
  return shown.fields.every((field, index) => {
    const next = now.fields[index];
    return (
      next !== undefined &&
      next.fieldId === field.fieldId &&
      isCodeBox(field.field) &&
      codeBoxScore(field.field, next.field) !== undefined &&
      next.frameOrigin === now.origin &&
      field.frameId === next.frameId &&
      field.ownerFrame !== undefined &&
      next.ownerFrame === field.ownerFrame &&
      field.unread !== true &&
      next.unread !== true &&
      next.visible &&
      next.covered !== true
    );
  });
}
