/**
 * "GO AND APPROVE THAT OTHER ITEM" is nothing to do: the other item has its own Approve, and that press IS the approval. A ferret that asks for it as
 * a step (or as a Got it) sends the owner somewhere else and then waits for a tick that says nothing. It gets the item back with one sentence.
 * It is known by its words, so it is narrow on purpose: the words must START with the yes ("Approve …", "Go and approve …", "Open the agenda and
 * accept …") AND name another item (`^A12`) or the agenda as the place. A yes that is given anywhere else ("Approve the sign-in on your phone") is
 * a real step.
 */

/** Words before the verb that only lead to it. The signs between two of them stand in ONE place of the pattern, or a row of them is tried in every split. */
const LEADS = String.raw`(?:(?:please|first|then|now|go|open|to|into|and|your|the|agenda|item|\^A[1-9][0-9]*)[\s,:]*)*`;
const SAYS_YES = new RegExp(
  `^[^\\p{L}^]*${LEADS}(?:approve|accept|confirm|sign off|say yes|give (?:it )?(?:your|a|the) yes)(?!\\p{L})`,
  'iu',
);
const ANOTHER_ITEM = /\^A[1-9][0-9]*/u;
const THE_AGENDA = /\b(?:on|in|from|at|open) (?:your|the) agenda\b|\bagenda item\b/iu;

export const isPointerStep = (words: string): boolean =>
  SAYS_YES.test(words) && (ANOTHER_ITEM.test(words) || THE_AGENDA.test(words));

/** The refusal for the first thing an item asks for that only points to another approval; `undefined` when there is none. */
export const pointerProblem = (item: {
  readonly type: string;
  readonly need?: string | null | undefined;
  readonly steps?: readonly { readonly text: string }[] | undefined;
}): string | undefined => {
  const asked =
    item.type === 'todo'
      ? (item.steps ?? []).map(step => step.text)
      : item.type === 'got-it' && typeof item.need === 'string'
        ? [item.need]
        : [];
  const pointer = asked.find(isPointerStep);
  if (pointer === undefined) return undefined;
  const words = pointer.length > 80 ? `${pointer.slice(0, 79)}…` : pointer;
  return `"${words}" only sends the owner to another item, and the Approve on that item is the approval: leave it out and wait for the answer there.`;
};
