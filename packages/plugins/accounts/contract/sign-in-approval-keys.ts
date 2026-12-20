/**
 * THE RAISE KEYS OF ACCOUNTS' ASKS (AsksApi v2): one key per card, `accounts.<kind>:<ids>`, namespaced with this plugin's
 * id so Accounts only ever touches its own. v2 asks carry no ref, so the key IS the card's name: the daemon raises with it
 * and the app reads the card back from it ({@link signInApprovalRefOfKey}). Each names ids only, never an account or a value.
 */
import { z } from 'zod';
import { SignInApprovalRefSchema, type SignInApprovalRef } from './wire.ts';

const NAMESPACE = 'accounts.';

/** The ask a ref's card is raised under. `identity-relink` carries WHEN it was forgotten too (see {@link identityRelinkKey}). */
export function signInApprovalKey(ref: Exclude<SignInApprovalRef, { kind: 'identity-relink' }>): string {
  switch (ref.kind) {
    case 'task-plan':
    case 'copy-plan':
      return `${NAMESPACE}${ref.kind}:${ref.planId}`;
    case 'rule-suggestion':
      return `${NAMESPACE}${ref.kind}:${ref.suggestion}`;
    case 'rule-suspended':
      return `${NAMESPACE}${ref.kind}:${ref.rule}`;
    case 'phone-approval':
    case 'copy-save':
    case 'device-code':
      return `${NAMESPACE}${ref.kind}:${ref.id}`;
    case 'recipe-proposal':
      return `${NAMESPACE}${ref.kind}:${ref.signIn}:${ref.proposal}`;
    case 'two-factor-seed':
      return `${NAMESPACE}${ref.kind}:${ref.stage}`;
    case 'sign-in-chain':
      return `${NAMESPACE}${ref.kind}:${ref.profile}:${ref.root}`;
    case 'sign-in-grant':
      return `${NAMESPACE}${ref.kind}:${ref.ferret}:${ref.profile}:${ref.root}`;
    case 'sign-in-stop':
      return `${NAMESPACE}${ref.kind}:${ref.stop}`;
  }
}

/** One forgetting is one ask: the key names the pair and WHEN it was forgotten, so a later forget asks again. */
export const identityRelinkKey = (held: {
  readonly signIn: string;
  readonly identity: string;
  readonly forgottenAt: string;
}): string => `${NAMESPACE}identity-relink:${held.signIn}:${held.identity}:${held.forgottenAt}`;

/** The pair and forgetting a relink key names; `undefined` for anything else. */
export function identityRelinkOfKey(
  key: string | undefined,
): { readonly signIn: string; readonly identity: string; readonly forgottenAt: string } | undefined {
  const prefix = `${NAMESPACE}identity-relink:`;
  if (key === undefined || !key.startsWith(prefix)) return undefined;
  const [signIn, identity, ...rest] = key.slice(prefix.length).split(':');
  if (signIn === undefined || identity === undefined || rest.length === 0) return undefined;
  return { signIn, identity, forgottenAt: rest.join(':') };
}

/** The ref a raise key names, checked by {@link SignInApprovalRefSchema}; `undefined` for a key that is not Accounts' or not whole. */
export function signInApprovalRefOfKey(key: string | undefined): SignInApprovalRef | undefined {
  if (key === undefined || !key.startsWith(NAMESPACE)) return undefined;
  const body = key.slice(NAMESPACE.length);
  const at = body.indexOf(':');
  if (at < 0) return undefined;
  const kind = body.slice(0, at);
  const ids = body.slice(at + 1).split(':');
  const first = ids[0] ?? '';
  const candidate: unknown = (() => {
    switch (kind) {
      case 'task-plan':
      case 'copy-plan':
        return { kind, planId: first };
      case 'rule-suggestion':
        return { kind, suggestion: first };
      case 'rule-suspended':
        return { kind, rule: first };
      case 'phone-approval':
      case 'copy-save':
      case 'device-code':
        return { kind, id: first };
      case 'recipe-proposal':
        return { kind, signIn: first, proposal: ids[1] ?? '' };
      case 'two-factor-seed':
        return { kind, stage: first };
      case 'sign-in-chain':
        return { kind, profile: first, root: ids[1] ?? '' };
      case 'sign-in-grant':
        return { kind, ferret: first, profile: ids[1] ?? '', root: ids[2] ?? '' };
      case 'sign-in-stop':
        return { kind, stop: first };
      case 'identity-relink':
        return { kind, signIn: first, identity: ids[1] ?? '' };
      default:
        return undefined;
    }
  })();
  const parsed = SignInApprovalRefSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/**
 * What the Agenda hands the renderer that draws one of Accounts' cards (`ask:sign-in-approval`): the ask's raise key (its
 * name), its words, and who it is from. A loose object, so the Agenda may add fields without breaking the card.
 */
export const SignInApprovalOnScreenSchema = z.looseObject({
  /** The ask's own id (machine-wide, `A3`): how the card opens the Requests modal on it. Absent from an older Agenda. */
  ask: z.string().optional(),
  raiseKey: z.string(),
  subject: z.string(),
  why: z.string().optional(),
  context: z.string().optional(),
  ferret: z.string().min(1),
  ferretName: z.string().optional(),
  projectId: z.string().optional(),
});
export type SignInApprovalOnScreen = z.infer<typeof SignInApprovalOnScreenSchema>;
