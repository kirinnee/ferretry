/**
 * THE WORDS OF LOOPS' OWNER ITEMS (pure). An item is a PICTURE of a waiting watch or a stopped loop: the card the app draws reads the
 * live state, and these words are what an app without the card (or with Loops blocked) shows. They say what is asked, and no command and no
 * id: the task is named by its title, and the card itself shows what to type where its buttons cannot be used.
 */
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import { clipAtWord, NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import { tripTitle } from '../rounds/breaker.ts';

export interface WatchItemFacts {
  readonly lead: string;
  /** The task's own title, when the Board gave it. */
  readonly taskTitle?: string | undefined;
}

/** "Approve a watch: <task title>", the title cut at a word; the plain sentence when there is none. */
export const watchItemTitle = (taskTitle: string | undefined): string => {
  const head = 'Approve a watch: ';
  return taskTitle === undefined || taskTitle.trim() === ''
    ? 'A watch waits for your approval'
    : `${head}${clipAtWord(taskTitle, NOTICE_TITLE_LENGTH - head.length)}`;
};

/** The first line: what is asked. */
export const watchItemWhy = (): string =>
  'A ferret asks to run a check on this machine. Nothing runs until you approve it.';

/** The details: which task, as whom it runs, and the buttons. */
export const watchItemContext = (facts: WatchItemFacts): string =>
  [
    `${facts.taskTitle === undefined ? '' : `It is for “${facts.taskTitle}”. `}It runs as \`${facts.lead}\`.`,
    'Read the command on the item before you approve it, and use its buttons.',
  ].join('\n');

export interface HeldItemFacts {
  readonly round: number;
  /** The Board hold's own words (the trip's reasons). */
  readonly words: string;
  /** The task's own title, when the Board gave it. */
  readonly taskTitle?: string | undefined;
}

/** "<task title> stopped after round 3", the title cut at a word; "A task" when there is none. */
export const heldItemTitle = (facts: HeldItemFacts): string => tripTitle(facts.taskTitle, 'A task', facts.round);

/** The first line: the first reason, then that nothing goes on until he chooses. */
export const heldItemWhy = (facts: HeldItemFacts): string => {
  const first = /^[\s\S]*?[.!?](?=\s|$)/u.exec(facts.words.trim())?.[0] ?? facts.words.trim();
  return clipAtWord(`${first} Nothing goes on until you choose.`, NOTICE_LINE_LENGTH);
};

/** The details: every reason, and the buttons. */
export const heldItemContext = (facts: HeldItemFacts): string =>
  [
    facts.words,
    'It needs your choice: use the buttons on the item (More rounds, New spec, Drop it).',
    'New spec parks the task until its ferret has written the new one.',
  ].join('\n');

/** What a lead is told when its watch's item closes, by how it ended. */
export const watchClosedWords = (task: string, how: 'approved' | 'withdrawn' | 'superseded'): string =>
  how === 'approved'
    ? `${task}: your watch is approved by the owner and runs now.`
    : how === 'withdrawn'
      ? `${task}: your watch is stopped (the owner rejected it, or it ended); nothing runs.`
      : `${task}: your watch changed (another command, lead or folder, or a new start) and needs a new approval: only the owner gives it, by typing the approve command himself.`;

/** Why a watch's item closes when the watch changed and a new item asks about the new one: the sentence the item carries. */
export const watchChangedWords = (): string =>
  'This watch changed (another command, lead or folder), so a new item asks about the new one.';

/** Why a watch's item closes when its task ended: the sentence the item carries, nothing is sent to anybody. */
export const watchEndedWithTaskWords = (stage: 'dropped' | 'done' | 'superseded'): string =>
  `The task was ${stage}, so the watch ended.`;

/** Who wrote the newest stage move or drop of the task: a person, a ferret by name, or the daemon. */
export type MovedBy =
  | { readonly kind: 'owner' }
  | { readonly kind: 'ferret'; readonly name: string }
  | { readonly kind: 'daemon' };

/** The words in a reason: after the label an owner's button wrote (`more rounds: <words>`), or the whole typed reason. */
const wordsOf = (reason: string | undefined): string | undefined => {
  if (reason === undefined || reason.trim() === '') return undefined;
  const labelled = /^(?:more rounds|new spec|drop)(?:: ([\s\S]*))?$/u.exec(reason);
  return labelled === null ? reason : labelled[1]?.trim() === '' ? undefined : labelled[1];
};

/** One message of the lead's ending of a stopped loop: to whom, and what. */
export interface HeldClosedMessage {
  readonly to: string;
  readonly text: string;
}

/**
 * What is told when the item of a stopped loop closes, by where the task stands now and WHO moved it. The holder (the ferret that runs
 * the rounds) starts them again after More rounds; after New spec only the task's OWNER ferret may write the new spec (a holder is
 * refused `fy task supersede`), so it is told the command and the holder is told who writes it. Nothing is said for any other ending.
 */
export const heldClosedMessages = (input: {
  readonly task: string;
  readonly stage: string | undefined;
  readonly reason?: string | undefined;
  readonly by?: MovedBy | undefined;
  /** The ferret that runs the rounds. */
  readonly holder: string;
  /** The task's owner ferret, when it is a ferret. */
  readonly ownerFerret?: string | undefined;
}): readonly HeldClosedMessage[] => {
  const { task, stage, holder, ownerFerret } = input;
  const person = input.by?.kind === 'owner';
  const by = input.by;
  const who =
    by === undefined ? 'someone' : by.kind === 'owner' ? 'the owner' : by.kind === 'ferret' ? by.name : 'the daemon';
  const text = wordsOf(input.reason);
  // His words only for a person's own act; a ferret's reason is given as that ferret's.
  const tail = person
    ? text === undefined
      ? 'He wrote no words.'
      : `His words: “${text}”.`
    : text === undefined
      ? 'No reason was given.'
      : `${who}'s reason: “${text}”.`;
  if (stage === 'work')
    return [
      {
        to: holder,
        text: `${task}: ${person ? 'the owner chose More rounds' : `${who} moved the task back to work`}; the task is back at work. ${tail} Start the rounds again with \`${SHOWN_COMMANDS.roundStart(task)}\`.`,
      },
    ];
  if (stage === 'parked') {
    const parked = `${task}: ${person ? 'the owner chose New spec' : `${who} parked the task`}; the task is parked.`;
    // Three owners: the holder itself writes it; the person (or nobody left) is asked by the holder; another ferret is named.
    if (ownerFerret === holder)
      return [
        { to: holder, text: `${parked} ${tail} Write the new spec with \`${SHOWN_COMMANDS.taskSupersede(task)}\`.` },
      ];
    if (ownerFerret === undefined)
      return [
        {
          to: holder,
          text: `${parked} ${tail} Ask the owner for the new spec: only he, or the task's owner ferret, may write it, and you only hold the task.`,
        },
      ];
    return [
      {
        to: ownerFerret,
        text: `${parked} ${tail} You own it: write the new spec with \`${SHOWN_COMMANDS.taskSupersede(task)}\`.`,
      },
      {
        to: holder,
        text: `${parked} ${tail} Its owner ferret ${ownerFerret} writes the new spec; a ferret that only holds the task may not.`,
      },
    ];
  }
  if (stage === 'dropped')
    return [{ to: holder, text: `${task}: ${person ? 'the owner' : who} dropped the task. ${tail}` }];
  return [];
};

/** Said to the owner when something answers an item through the generic path: the item stays, and what he typed is kept in the sentence. */
export const refusedAnswerWords = (typed: string | undefined, sentTo: string | undefined): string =>
  `${typed === undefined ? '' : `Your words${sentTo === undefined ? '' : ` were sent to ${sentTo}`}: “${typed}”. `}This item is answered with its own buttons; nothing was approved or changed.`;

/** The fewest characters of the task's own title worth telling (an ellipsis and a word or two). */
const MIN_TITLE_ROOM = 12;

/**
 * "<task title><tail>": the task named by its own title (never its id), cut at a word so the whole is at most a title's length; `plain`
 * (the sentence that names no task) when the Board gave no title. An owner who reads only the agenda cannot tell "A task has stopped
 * moving" from the next one; the title tells him which.
 */
export const titledItem = (taskTitle: string | undefined, tail: string, plain: string): string => {
  // A tail that leaves almost no room (a long callsign in it) would leave a title that names nothing: the plain sentence then.
  const room = NOTICE_TITLE_LENGTH - tail.length;
  return taskTitle === undefined || taskTitle.trim() === '' || room < MIN_TITLE_ROOM
    ? plain
    : `${clipAtWord(taskTitle, room)}${tail}`;
};
