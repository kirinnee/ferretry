/** What Asks types for another part of Ferretry stands under `tell:<part>:<id>`; an answer of the owner has an id of its own. */
const TOLD = /^tell:([a-z0-9-]+):/u;

/** What the owner decided on a plan, a design or a task, or answered a ferret's question with: worded by the part that asked, and their answer all the same. */
const ANSWERS: readonly (readonly [id: string, says: RegExp])[] = [
  ['tell:board:', /^The owner (?:approved|said|parked|put|does not decide|wants|wrote) /u],
  ['tell:git-accounts:gh-ask-', /^The person (?:said no|gave no plain yes) [\s\S]* They said: “/u],
];

/** The parts a person knows by another name than their id. */
const NAMES: Readonly<Record<string, string>> = { asks: 'Agenda', kernel: 'Settings' };

/**
 * Whose words Asks types into a ferret: `Asks` for the owner's answer, and the part's name for a sentence Ferretry worded itself, which is then no word of
 * the owner's for anybody who reads it. By the id of the send; the words only tell an answer a part hands on from that part's own news.
 */
export const speakerOf = (sendId: string, message: string): string => {
  const part = TOLD.exec(sendId)?.[1];
  if (part === undefined || ANSWERS.some(([id, says]) => sendId.startsWith(id) && says.test(message))) return 'Asks';
  const words = part.replaceAll('-', ' ');
  return NAMES[part] ?? `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};
