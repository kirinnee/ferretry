/**
 * The notices of Ferretry that only tell a ferret what to do, each with the one sentence a person reads in their place. Every sentence is written by
 * hand, is true of every form of its notice and ends; it follows the name of its part ("Warden · Declined a command") and stands on one line of the
 * narrowest phone. The notice itself stands whole behind "Show". A notice that tells the person something
 * (allowed, refused, moved, stopped, not delivered) does not belong here, and one that nobody listed stands whole: what is new is never hidden.
 * The rows take every notice from the code that writes it, so a notice that is worded anew is seen there.
 */
const SPEAKS_TO_THE_FERRET: readonly (readonly [opens: RegExp, says: string])[] = [
  [/^\[attention check\] Your last reply asked the owner to:/u, 'Reminder: ask it on the agenda.'],
  [/^\[attention check\] Your answer to the owner /u, 'Reminder: answer on the agenda.'],
  [/^\[attention check\] Your turn ended with no word /u, 'Reminder: tell it on the agenda.'],
  [/^\[attention check\] (?:The owner|Owner) replied /u, 'Reminder: answer on the agenda.'],
  [/^\[attention check\] /u, 'Reminder: look at the agenda.'],
  [/^Ferretry's Warden: your last turn ended on a question to the owner, /u, 'Reminder: ask it on the agenda.'],
  [/^Your turn is over and nothing of yours is running\. /u, 'Reminder: say if it is done.'],
  [/^(?:A task|Tasks) of yours stands? still:/u, 'Reminder: move its task on.'],
  [/^Are you done\? If yes, /u, 'Asked if it is done.'],
  [/^Liveness check: /u, 'Asked if it still works.'],
  [/^The Warden checked on you: an error of the service cut off /u, 'A service error cut off its turn.'],
  [/^The Warden checked on you(?::| \()/u, 'Checked on this ferret.'],
  [/^Warden declined your last command prompt \(it did not run\)\. /u, 'Declined a command: it did not run.'],
  // The command may be as long as it likes, so it stands behind "Show".
  [/^The owner allowed this command once: /u, 'The owner allowed a command once.'],
];

/** The sentence a person reads in place of a notice that only tells the ferret what to do. */
export const saidToFerret = (text: string): string | undefined =>
  SPEAKS_TO_THE_FERRET.find(([opens]) => opens.test(text))?.[1];

/** What is no sentence: a step of a list, a marked line of somebody's output, a fence, a command, a set-in line. */
const NO_SENTENCE = /^(?: {4}|\t| {0,3}(?:[-*•] |\d+\. |>|```|\$ ))/u;

/** The sentences a notice begins with, whole: up to a blank line or the first line that is none, without the line that only leads over to it. */
export function openingSentences(text: string): string {
  const paragraph = (text.trim().split(/\n[^\S\n]*\n/u, 1)[0] ?? '').split('\n');
  const at = paragraph.findIndex((line, index) => index > 0 && NO_SENTENCE.test(line));
  const said = at < 0 ? paragraph : paragraph.slice(0, at);
  return (at > 1 && said.at(-1)?.trimEnd().endsWith(':') === true ? said.slice(0, -1) : said).join('\n').trimEnd();
}
