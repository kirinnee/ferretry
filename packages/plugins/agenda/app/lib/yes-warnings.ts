/** What a yes can do that a person wants to know before it: five sentences of the note that Board writes into the question of a yes (`noteBeforeYes` in `plan-item.ts`). */

/** How the note begins. Only a paragraph that STARTS so is the note: a ferret's own words stand behind a list mark. */
const NOTE = '**Before you say yes:**';
const MATTERS = /stored data|spend money|hard to undo|sign-in or security|limit you agreed to/u;

/** Those sentences on one line; nothing where the note has none of them. */
export const yesWarnings = (where: string | undefined): string | undefined => {
  const note = where?.split('\n\n').find(part => part.startsWith(NOTE));
  const said = note
    ?.slice(NOTE.length)
    .split(/(?<=\.)\s+/u)
    .map(each => each.trim())
    .filter(each => MATTERS.test(each));
  return said === undefined || said.length === 0 ? undefined : said.join(' ');
};
