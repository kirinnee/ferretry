import { everySignSeen } from '@ferretry/std';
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
  return answer.kind === 'may'
    ? `You may run commands on ${name} until ${clockTime(answer.until)}. fy remote run ${typedFor(answer.worker)} -- <command>`
    : `The owner is asked whether you may run commands on ${name}. You are told when they have answered: go on with other work, or end your turn.`;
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
