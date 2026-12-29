/**
 * THE REFERENCE PROOF HOOKS CONVERSATION OFFERS (§5.2; docs/reference-standard.md §6): how a reader learns that a token such
 * as `+ferretry` names something real, from the plugin that owns the thing.
 *
 * The SHAPE (`ReferenceProof`: scope, subscribe, watch, want, prove, href, open) and the reader that uses it live in `@ferretry/app`
 * (`references/reference-proof.ts`), where the chat, the agenda and the board all reach without depending on one another. A
 * contract may not import the app, so this file only DECLARES the names and narrows a provided value; a unit test pins that
 * this narrowing and the app's `isReferenceProof` agree.
 *
 * ONE NAME PER KIND, because a hook name has exactly one provider. A kind is declared here when its owner provides it (the
 * app-hooks check refuses an offered name nobody gives, so a kind is added to this record AND gets its provider in one commit):
 * `project` (Projects), `task` (Board), `attention` (Agenda), `loop` (Loops), `skill` (Skills), `terminal` (Terminals), `browser` (Browsers), `phone` (Devices), `pull` (Pulls) and `attachment` (Conversation: the file list it keeps).
 */

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Whether a provided value has the shape of a reference proof (see `@ferretry/app`'s `ReferenceProof`). */
export const isConversationReferenceProof = (value: unknown): boolean =>
  isRecord(value) &&
  (value.scope === 'machine' || value.scope === 'ferret') &&
  typeof value.subscribe === 'function' &&
  typeof value.watch === 'function' &&
  typeof value.prove === 'function' &&
  (value.href === undefined || typeof value.href === 'function') &&
  (value.open === undefined || typeof value.open === 'function') &&
  (value.want === undefined || typeof value.want === 'function') &&
  (typeof value.href === 'function' || typeof value.open === 'function');

/** `conversation.reference-proof.task`: `&F12`, provided by Board. */
export const CONVERSATION_REFERENCE_PROOF_TASK_HOOK = 'conversation.reference-proof.task' as const;

/** `conversation.reference-proof.attention`: `^A3`, provided by Agenda. */
export const CONVERSATION_REFERENCE_PROOF_ATTENTION_HOOK = 'conversation.reference-proof.attention' as const;

/** `conversation.reference-proof.topic`: `#T12`, provided by Topics. */
export const CONVERSATION_REFERENCE_PROOF_TOPIC_HOOK = 'conversation.reference-proof.topic' as const;
/** `conversation.reference-proof.loop`: `~L4`, provided by Loops. */
export const CONVERSATION_REFERENCE_PROOF_LOOP_HOOK = 'conversation.reference-proof.loop' as const;

/** `conversation.reference-proof.skill`: `/name` and `$name`, provided by Skills. */
export const CONVERSATION_REFERENCE_PROOF_SKILL_HOOK = 'conversation.reference-proof.skill' as const;

/** `conversation.reference-proof.terminal`: `%terminal:<key>`, provided by Terminals. */
export const CONVERSATION_REFERENCE_PROOF_TERMINAL_HOOK = 'conversation.reference-proof.terminal' as const;

/** `conversation.reference-proof.browser`: `%browser:<key>`, provided by Browsers. */
export const CONVERSATION_REFERENCE_PROOF_BROWSER_HOOK = 'conversation.reference-proof.browser' as const;

/** `conversation.reference-proof.phone`: `%phone:<key>`, provided by Devices. */
export const CONVERSATION_REFERENCE_PROOF_PHONE_HOOK = 'conversation.reference-proof.phone' as const;

/** `conversation.reference-proof.attachment`: `%attachment:<id>/<name>`, provided by Conversation itself (it lists a ferret's stored files). */
export const CONVERSATION_REFERENCE_PROOF_ATTACHMENT_HOOK = 'conversation.reference-proof.attachment' as const;

/** `conversation.reference-proof.pull`: `%pull:owner/repo#7`, provided by Pulls. */
export const CONVERSATION_REFERENCE_PROOF_PULL_HOOK = 'conversation.reference-proof.pull' as const;

/** `conversation.reference-proof.project`: `+handle`, provided by Projects. */
export const CONVERSATION_REFERENCE_PROOF_PROJECT_HOOK = 'conversation.reference-proof.project' as const;

/** The reference-proof hooks offered, each with the narrowing of its value. */
export const CONVERSATION_REFERENCE_PROOF_HOOKS = {
  [CONVERSATION_REFERENCE_PROOF_PROJECT_HOOK]: isConversationReferenceProof,
  [CONVERSATION_REFERENCE_PROOF_TASK_HOOK]: isConversationReferenceProof,
  [CONVERSATION_REFERENCE_PROOF_ATTENTION_HOOK]: isConversationReferenceProof,
  [CONVERSATION_REFERENCE_PROOF_TOPIC_HOOK]: isConversationReferenceProof,
  [CONVERSATION_REFERENCE_PROOF_LOOP_HOOK]: isConversationReferenceProof,
  [CONVERSATION_REFERENCE_PROOF_SKILL_HOOK]: isConversationReferenceProof,
  [CONVERSATION_REFERENCE_PROOF_TERMINAL_HOOK]: isConversationReferenceProof,
  [CONVERSATION_REFERENCE_PROOF_BROWSER_HOOK]: isConversationReferenceProof,
  [CONVERSATION_REFERENCE_PROOF_PHONE_HOOK]: isConversationReferenceProof,
  [CONVERSATION_REFERENCE_PROOF_ATTACHMENT_HOOK]: isConversationReferenceProof,
  [CONVERSATION_REFERENCE_PROOF_PULL_HOOK]: isConversationReferenceProof,
} as const;
