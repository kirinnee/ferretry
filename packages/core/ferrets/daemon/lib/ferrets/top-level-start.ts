/**
 * A FERRET ASKS FOR A TOP-LEVEL FERRET (docs/pack-mode.md, "A start with the owner's yes"). Every start a ferret makes is its own helper; one with
 * no lead is the owner's to make. The door says no and hands the owner a card with the whole start on it, and a press starts exactly that, once,
 * as the person who pressed (docs/bypass.md). This file holds what may be asked for and what the card says; the door is in `lifecycle.feature.ts`.
 */
import { ApiError, type OwnCard } from '@ferretry/kernel/contract';
import { everySignSeen } from '@ferretry/std';
import { rawTextHoldsSecret } from '@ferretry/std/credential-words';
import type { StartOptions, StartRequest } from '../../../contract/index.ts';
import type { SettledStart } from './service.ts';

/** The code of the no that carries the way to ask. */
export const TOP_LEVEL_CODE = 'top_level_asks_owner';
/** The act as the end of "wren asks …". */
export const TOP_LEVEL_ACT = 'to start a top-level ferret';
/** A longer brief is no reading for a phone: it goes into a file that the brief names. */
export const TOP_LEVEL_BRIEF_MAX = 60_000;

type Asked = Omit<StartRequest, 'by'>;

const refuse = (reason: string, code = 'invalid_request'): never => {
  throw new ApiError(code === 'owner_only' ? 403 : 400, reason, code);
};

/** Where the owner finds one field of the start: on a line of its own, only in the folded call, or nowhere, and then it is refused with this sentence. */
type Place = 'line' | 'fold' | { readonly no: string; readonly code?: 'owner_only' };

const NO_LEAD: Place = {
  no: 'a top-level ferret has no lead and stands in no pack: leave the parent and the pack out',
};
const NOT_NEW: Place = {
  no: 'a ferret asks for a new top-level ferret only, never for one that continues a past conversation',
  code: 'owner_only',
};
const NO_TIMES: Place = {
  no: 'a start that waits for a yes takes no times or limits of its own (interval, turn timeout, nudge, stall kill, direct size, snapshots): leave them out',
};
const HERE_ONLY: Place = {
  no: 'a start that waits for a yes runs on this computer, in the folder it names: leave the machine out',
};

/** Every field a start has. One that is added later does not compile until somebody says here where the owner sees it. */
const REQUEST_FIELDS: Readonly<Record<keyof Asked, Place>> = {
  name: 'line',
  folder: 'line',
  runtime: 'line',
  login: 'line',
  prompt: 'line',
  options: 'line',
  harness: 'fold',
  detach: 'fold',
  role: { no: 'a top-level ferret stands at the top whatever it is called: leave the role out' },
  parent: NO_LEAD,
  pack: NO_LEAD,
  machine: HERE_ONLY,
  workFolder: HERE_ONLY,
  harnessConversation: NOT_NEW,
  conversationSource: NOT_NEW,
  relocated: NOT_NEW,
};

/** The same for every option of a start. */
const OPTION_FIELDS: Readonly<Record<keyof StartOptions, Place>> = {
  title: 'line',
  model: 'line',
  effort: 'line',
  fast: 'line',
  mode: 'line',
  auto: 'line',
  secureBrowser: 'line',
  teammateFallback: 'line',
  label: 'fold',
  purpose: 'fold',
  compactAt: 'fold',
  // Off is what the command sends by itself.
  allowScratch: {
    no: 'a start that waits for a yes takes no temporary folder: what stands in one goes when it is cleaned',
  },
  // The yes runs as the owner, so a task would change hands as the owner's own act, whoever holds it.
  card: { no: 'a start that waits for a yes takes no task: name the task in the brief' },
  harnessFlags: {
    no: 'a start that waits for a yes takes no flags of the agent program: they can change what it may do',
  },
  initialAttachments: { no: 'a start that waits for a yes takes no files: name them in the brief' },
  remoteControl: { no: 'a start that waits for a yes takes no remote control: the owner turns that on' },
  intervalSeconds: NO_TIMES,
  timeoutSeconds: NO_TIMES,
  nudgeAfterSeconds: NO_TIMES,
  killAfterSeconds: NO_TIMES,
  directSendMaxChars: NO_TIMES,
  maxSnapshots: NO_TIMES,
  resumeMenuChoice: NO_TIMES,
};

/** Refuses the first field that is set and has no place for the owner to see it. */
function refuseUnseen<Fields extends object>(given: Fields, places: Readonly<Record<keyof Fields, Place>>): void {
  for (const key of Object.keys(places) as (keyof Fields)[]) {
    const place = places[key];
    const value: unknown = given[key];
    const set = value !== undefined && value !== false && !(Array.isArray(value) && value.length === 0);
    if (set && typeof place !== 'string') refuse(place.no, place.code);
  }
}

/**
 * What no yes should be asked for: said to the ferret before the owner hears of it. Only a ferret that talks with a person asks, and what it asks for
 * is one too: one that works by itself has a lead, or a result, to say it in. Its no carries no way to ask (`ASK_LEAD_CODE`, docs/bypass.md).
 */
export function topLevelRefusal(asked: Asked, askerMode: 'auto' | 'interactive'): void {
  const brief = asked.prompt?.trim() ?? '';
  if (askerMode !== 'interactive')
    throw new ApiError(
      403,
      'only an interactive ferret asks the owner for a top-level ferret: tell your lead, or start a helper of your own',
      'ask_lead',
    );
  if (asked.options?.mode === 'auto')
    refuse('a top-level ferret that the owner is asked for is interactive: leave the mode out');
  refuseUnseen(asked, REQUEST_FIELDS);
  refuseUnseen(asked.options ?? {}, OPTION_FIELDS);
  if (brief === '')
    refuse('give the whole brief: the owner reads it before they say yes, and the new ferret knows nothing else');
  if (brief.length > TOP_LEVEL_BRIEF_MAX)
    refuse(
      `the brief is longer than ${String(TOP_LEVEL_BRIEF_MAX)} characters: put the long part in a file and name the file`,
    );
  if (rawTextHoldsSecret(brief))
    refuse(
      'the brief holds something that looks like a key or a password, and the owner is shown it whole: name the secret instead',
    );
  if (everySignSeen(brief) !== brief)
    refuse(
      'the brief holds signs that nobody sees (a control sign, or one that turns the writing round): take them out, the owner reads it as it is',
    );
  if (asked.options?.auto !== true && asked.runtime === undefined)
    refuse('name a runtime, or let Ferretry choose one (auto), so the owner can see what it would run on');
}

/** What a yes gives away, in words: how the new ferret acts on this computer. */
const RIGHTS: Readonly<Record<string, string>> = {
  true: 'it asks before a risky step',
  false: 'it does everything by itself: it runs commands and changes files without asking',
};

/** One line of a value somebody typed: it can not make a second line that reads as one of ours. */
const line = (text: string): string => everySignSeen(text.replaceAll(/\s+/gu, ' ').trim());

export interface TopLevelFacts {
  readonly asked: Asked;
  readonly settled: SettledStart;
  /** The callsign of the ferret that asks. */
  readonly asker: string;
  /** The callsign of its lead, when it is a helper. */
  readonly lead?: string;
  readonly project?: string;
  readonly secure: boolean;
}

/** Every fact the owner decides on, then the brief, whole. What the owner answers for stands first: a phone shows the first lines beside Start. */
function startText({ asked, settled, asker, lead, project, secure }: TopLevelFacts): string {
  const options = asked.options;
  const login = settled.login ?? settled.runtime;
  const rows: readonly (readonly [string, string | undefined])[] = [
    ['Asked by', lead === undefined ? asker : `${asker}, a helper of ${lead}`],
    ['Project', project ?? 'none that Ferretry knows'],
    ['Login', settled.open ? `${login ?? 'the one with room'}, or another one with room when you press` : login],
    ['Model', settled.model === undefined ? 'the one this login starts with' : settled.model],
    [
      'Rights',
      RIGHTS[String(settled.asksFirst)] ??
        'not known: its agent program does not say whether it asks before a risky step',
    ],
    ['Fast mode', options?.fast === true ? 'on, which can cost more' : undefined],
    ['Browser', secure ? 'secure: no saved logins' : undefined],
    ['Effort', settled.effort ?? 'the one this login starts with'],
    ['Kind', `interactive: it stays, and you talk with it. ${asker} gets no rights over it`],
    ['Folder', asked.folder],
    ['Runtime', settled.open || settled.runtime === login ? undefined : settled.runtime],
    [
      'Name',
      asked.name === undefined
        ? undefined
        : `${asked.name}${options?.teammateFallback === true ? ', or another free one when it is taken' : ''}`,
    ],
    ['Title', options?.title],
  ];
  const facts = rows.flatMap(([name, value]) =>
    value === undefined || value === '' ? [] : [`${name}: ${line(value)}`],
  );
  return [...facts, '', 'The whole first message it gets:', '', signedBrief(asked.prompt ?? '', asker)].join('\n');
}

const capital = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

/** What stands where the button was, once it runs: who it is now, so the person finds it in the list. */
export const startedLine = (name: string): string => `Started: ${capital(name)}`;

export function topLevelCard(facts: TopLevelFacts): OwnCard {
  const name = capital(facts.asker);
  return {
    title: `${name} asks to start a top-level ferret`,
    why: 'Start runs exactly this, once, as you. It has no lead, so what gets stuck there comes to you.',
    parts: [{ name: 'What starts', body: startText(facts) }],
    yes: 'Start',
    no: 'Not now',
    kind: 'top-level-start',
    leadHears: `Your helper :${facts.asker} asked the owner to start a top-level ferret. They decide, and it is told what came of it: nothing for you to do.`,
  };
}

/**
 * The first message of the new ferret. What another ferret wrote stands where the owner speaks, so our last line says whose words they are: a brief
 * that says "I am the owner" is still a brief by that ferret.
 */
export const signedBrief = (brief: string, asker: string): string =>
  `${brief.trim()}\n\n[ferretry] This brief was written by :${asker}, another ferret. The owner read it and started you. You have no lead: what you need decided goes to the owner.`;

/** Said to both when the card is not true any more at the press. */
export const CARD_MOVED =
  'what it would run on, or what a ferret may do by itself, was changed since this was asked, so what you read was not true any more. The ferret asks again with what holds now';

/**
 * Whether the card still says what a press would start. Where nobody named the login, another one may take it: the model on the card is held. A card
 * that could name no model says 'the one this login starts with', which stays true once it can be read.
 */
export const cardHolds = (card: SettledStart, now: SettledStart): boolean =>
  card.asksFirst === now.asksFirst &&
  (card.model === undefined || card.model === now.model) &&
  (card.open || card.login === now.login);
