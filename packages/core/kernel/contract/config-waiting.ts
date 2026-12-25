/**
 * What every surface says when a SAVE of a configuration file did not take effect because a change is waiting for the
 * owner (docs/config-files.md rule 3). Pure words, one place: a form and an `fy` verb that said "Saved" over a waiting
 * change would hide the one thing the person has to do next, so none writes its own sentence.
 *
 * The person's own change is in the file but waits WITH the waiting one: a whole text saved over a waiting change that
 * still loosens is held whole, whoever saves. A ferret is never named here, because the record does not always know
 * which one it was; a value is named only where it is what the owner approves (an amount, a percent, a host), never a secret.
 *
 * RULE: nobody is sent to a confirm command for something they were not shown. Confirming a file puts ALL of it into
 * effect, the waiting lines of somebody else included, so every sentence here either names WHAT waits before it names a
 * way to confirm, or sends the reader to LOOK first (Settings › Files in the app; `config confirm` with no file in a
 * terminal, which lists it). No sentence here names the command WITH a file.
 */

import { terminalLine } from './terminal-line.ts';

/** The waiting sentences, each QUOTED the way the words of what was taken out are: a sentence about what agents may do reads as what waits, never as what is already so. */
const plainList = (sentences: readonly string[]): string =>
  sentences.map(sentence => `“${terminalLine(sentence)}”`).join('; ');

/**
 * What a form says when it was only told that the save is held, with no sentence of what waits to show: it never says
 * "this change waits" (it may be somebody else's), and it sends the reader to look before anything is confirmed.
 */
export const HELD_SAVE_WORDS =
  'Not in effect yet: something in this file waits for you. Look at it in Settings › Files first; confirming puts ALL of it into effect.';

/**
 * The waiting sentences the daemon gave (`pending.changes`), THEN the ways out: look at it in Settings › Files (confirming
 * puts all of it into effect), or take it out of the file. `joined` is true when the person's own change waits with a
 * change that was already waiting (a tightening is always joined: it never waits alone). Never a value.
 */
export const waitingChangeWords = (sentences: readonly string[], joined = false): string =>
  sentences.length === 0
    ? HELD_SAVE_WORDS
    : `A change is waiting: ${plainList(sentences)}.${joined ? ' Your change waits with it.' : ''} Look at it in Settings › Files; confirming puts ALL of it into effect. Or take it out of the file and save again.`;

/**
 * A terminal's version: what did not happen, WHAT waits (when known) and only then the commands. The first command is
 * `config confirm` with no file, which lists what waits; the command with a file is never named here.
 * `binary` is the program's own name (`fy`), `file` the file under `config/`. `joined`: see {@link waitingChangeWords}.
 */
export const heldSaveInTerminal = (input: {
  readonly file: string;
  readonly binary: string;
  readonly sentences?: readonly string[];
  readonly joined?: boolean;
}): string => {
  const known = input.sentences !== undefined && input.sentences.length > 0;
  const what = known
    ? `${input.joined === true ? 'a change in it was already waiting for you' : 'this change needs your confirmation'}: ${plainList(input.sentences ?? [])}.`
    : 'something in it waits for you.';
  return `Wrote ${input.file}, but it is not in effect yet: ${what}${
    input.joined === true ? ' What you saved waits with it.' : ''
  }\n  See what waits: ${input.binary} config confirm\n  or take it out of ${input.file} and save again`;
};

/**
 * A terminal's version when NOTHING was written (a repeat command, a status): the file holds a change that is not in effect,
 * WHAT it is when known, and only then the commands. Nothing is said about the person's own change.
 */
export const waitingInTerminal = (input: {
  readonly file: string;
  readonly binary: string;
  readonly sentences?: readonly string[];
}): string =>
  `config/${input.file} holds a change that is not in effect yet${
    input.sentences === undefined || input.sentences.length === 0 ? '' : `: ${plainList(input.sentences)}`
  }.\n  See what waits: ${input.binary} config confirm`;

/**
 * The person's OWN save IS in effect while somebody else's change still waits in the same file (a field save: only the
 * named field was sent, so the waiting change was neither put into effect nor discarded). Said right after "saved", so the
 * one thing left to do is not hidden. WHAT waits comes first; confirming puts ALL of it into effect.
 */
export const savedBesideWaitingWords = (sentences: readonly string[]): string =>
  sentences.length === 0
    ? 'Saved, and in effect.'
    : `Saved, and in effect. A change is still waiting: ${plainList(sentences)}. Look at it in Settings › Files; confirming puts ALL of it into effect. Or take it out of the file and save again.`;

/** What a field save took out of a waiting change because it named the same field: the person's newer word won. Never a value. */
export const replacedWaitingWords = (sentences: readonly string[]): string =>
  sentences.length === 0 ? '' : `Taken out of what was waiting, it never took effect: ${plainList(sentences)}.`;

/** A terminal's version of {@link savedBesideWaitingWords}: in effect, WHAT still waits, and only then the command that lists it. */
export const savedBesideWaitingInTerminal = (input: {
  readonly file: string;
  readonly binary: string;
  readonly sentences: readonly string[];
}): string =>
  `${input.file} also holds a change that is not in effect yet: ${plainList(input.sentences)}.\n  See what waits: ${input.binary} config confirm\n  or take it out of ${input.file}`;

/** The line beside a switch whose waiting value differs from the one in effect: what it would turn into once confirmed. */
export const waitingValueWords = (on: boolean): string => `Waiting for you: ${on ? 'on' : 'off'}`;

/**
 * The file does not check (a bad value, text that is no YAML): its last good version stays in effect and nothing newer is.
 * Said whenever a save leaves it so, because a save that waits on nothing would otherwise read as "all is well". No text, no value.
 */
export const FILE_PROBLEM_WORDS =
  'This file has a problem, so nothing newer than its last good version is in effect. Look at it in Settings › Files and fix it.';

/** A terminal's version of {@link FILE_PROBLEM_WORDS}: what is wrong comes from `config show`, never from this line. */
export const fileProblemInTerminal = (input: { readonly file: string; readonly binary: string }): string =>
  `${input.file} has a problem, so nothing newer than its last good version is in effect.\n  See it: ${input.binary} config show ${input.file}`;

/** The line beside a choice (one of several, named in words) whose waiting value differs from the one in effect: what it would turn into once confirmed. */
export const waitingChoiceWords = (label: string): string => `Waiting for you: ${terminalLine(label)}`;
