import { everySignSeen } from '@ferretry/std';
import type { YesAllows } from '@ferretry/plugin-remotes/contract';
import type { AskAnswer, WorkerCard } from './wire.ts';

/** For a ferret that asks while a computer links again: it is not gone for good. */
export const comingBackTold = (name: string): string =>
  `The link to ${name} ended a moment ago. It links again by itself, most often within a minute: try again then.`;

/** A computer as a person is told of it: by the name it was added under, and by the end of its id too when another one bears a name of it. */
export const calledOf = ({ name, sign }: { readonly name: string; readonly sign?: string | undefined }): string =>
  sign === undefined ? name : `${name} (…${sign})`;
/** Said beside that name wherever a person decides by it: a computer chooses what it calls itself. */
export const itselfTold = ({ name, itself }: Pick<WorkerCard, 'name' | 'itself'>): string | undefined =>
  itself === name ? undefined : `It calls itself ${itself} today.`;
/** One line of the card for each thing a yes allows there. */
const ALLOWS_TOLD: Readonly<Record<YesAllows, string>> = {
  run: 'Commands.',
  terminal: 'Live terminals. You see them under Terminals and can type in them or end them.',
};
/** What a yes allows, when it is more than commands: a card says all of it before it is signed. */
export const allowsTold = (can: readonly YesAllows[]): readonly string[] =>
  can.some(each => each !== 'run') ? can.map(each => ALLOWS_TOLD[each]) : [];
const NAMED: Readonly<Record<YesAllows, string>> = { run: 'commands', terminal: 'terminals' };
/** `commands and terminals` */
export const allowsNamed = (can: readonly YesAllows[]): string => {
  const names = can.map(each => NAMED[each]);
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
};
/** What a ferret asks to do and may do, in the words of a sentence: `run commands`, `use commands and terminals`. */
export const allowsDoing = (can: readonly YesAllows[]): string =>
  can.every(each => each === 'run') ? 'run commands' : `use ${allowsNamed(can)}`;
/** The same before the name of the computer in a title, which is short: what a yes allows stands on the card. */
export const wantsTo = (can: readonly YesAllows[]): string =>
  can.every(each => each === 'run') ? 'wants to run commands on' : 'wants to use';
/** What a ferret types for it. */
export const typedFor = ({ id, name, sign }: Pick<WorkerCard, 'id' | 'name' | 'sign'>): string =>
  sign === undefined ? name : id;

/** `12:40 AM`, by the clock and place of the computer that prints it. */
export const clockTime = (ms: number): string =>
  new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** What a ferret is told when it asked. */
export function askTold(answer: AskAnswer): string {
  if (answer.kind === 'refused') return answer.sentence;
  const name = calledOf(answer.worker);
  const doing = allowsDoing(answer.worker.can);
  return answer.kind === 'may'
    ? `You may ${doing} on ${name} until ${clockTime(answer.until)}. fy remote run ${typedFor(answer.worker)} -- <command>`
    : `The owner is asked whether you may ${doing} on ${name}. You are told when they have answered: go on with other work, or end your turn.`;
}

const PLAIN = /^[\w@%+=:,./-]+$/u;
/** A command as one line a person can read. Never run. */
export const commandLine = (argv: readonly string[]): string =>
  argv.map(word => (PLAIN.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)).join(' ');

export const spanWords = (minutes: number): string => {
  if (minutes % 60 !== 0) return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  return minutes === 60 ? '1 hour' : `${minutes / 60} hours`;
};

/** What a stranger wrote, on one line, every sign of it to be seen. */
export const wordsSeen = (text: string): string => everySignSeen(text).replaceAll(/\s+/gu, ' ').trim();
