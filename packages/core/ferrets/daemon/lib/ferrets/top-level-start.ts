/**
 * A FERRET ASKS FOR A TOP-LEVEL FERRET (docs/pack-mode.md, "A start with the owner's yes"). Every start a ferret makes is its own helper; one with
 * no lead is the owner's to make. The door says no and hands the owner a card with the whole start on it, and a press starts exactly that, once,
 * as the person who pressed (docs/bypass.md). This file holds what may be asked for and what the card says; the door is in `lifecycle.feature.ts`.
 */
import { ApiError, type OwnCard } from '@ferretry/kernel/contract';
import { everySignSeen } from '@ferretry/std';
import { rawTextHoldsSecret } from '@ferretry/std/credential-words';
import type { StartRequest } from '../../../contract/index.ts';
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
  if (asked.parent !== undefined || asked.pack !== undefined)
    refuse('a top-level ferret has no lead and stands in no pack: leave the parent and the pack out');
  if (asked.harnessConversation !== undefined || asked.conversationSource !== undefined)
    refuse(
      'a ferret asks for a new top-level ferret only, never for one that continues a past conversation',
      'owner_only',
    );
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
  if ((asked.options?.harnessFlags ?? []).length > 0)
    refuse('a start that waits for a yes takes no flags of the agent program: they can change what it may do');
  if (asked.options?.initialAttachments !== undefined)
    refuse('a start that waits for a yes takes no files: name them in the brief');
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

/** Every fact the owner decides on, then the brief, whole. */
function startText({ asked, settled, asker, lead, project, secure }: TopLevelFacts): string {
  const options = asked.options;
  const login = settled.login ?? settled.runtime;
  const rows: readonly (readonly [string, string | undefined])[] = [
    ['Asked by', lead === undefined ? asker : `${asker}, a helper of ${lead}`],
    ['Name', asked.name],
    ['Title', options?.title],
    ['Project', project ?? 'none that Ferretry knows'],
    ['Folder', asked.folder],
    ['Login', settled.open ? `${login ?? 'the one with room'}, or another one with room when you press` : login],
    ['Model', settled.model === undefined ? 'the one this login starts with' : settled.model],
    ['Effort', settled.effort],
    ['Fast mode', options?.fast === true ? 'on, which can cost more' : undefined],
    ['Kind', 'interactive: it stays, and you talk with it'],
    [
      'Rights',
      RIGHTS[String(settled.asksFirst)] ??
        'not known: its agent program does not say whether it asks before a risky step',
    ],
    ['Browser', secure ? 'secure: no saved logins' : undefined],
  ];
  const facts = rows.flatMap(([name, value]) =>
    value === undefined || value === '' ? [] : [`${name}: ${line(value)}`],
  );
  return [...facts, '', 'The whole first message it gets:', '', signedBrief(asked.prompt ?? '', asker)].join('\n');
}

export function topLevelCard(facts: TopLevelFacts): OwnCard {
  const name = facts.asker.charAt(0).toUpperCase() + facts.asker.slice(1);
  return {
    title: `${name} asks to start a top-level ferret`,
    why: 'Start runs exactly this, once, as you. The new ferret stands at the top of your list like one you started: it has no lead, so what gets stuck there comes to you. The ferret that asks gets no rights over it.',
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
