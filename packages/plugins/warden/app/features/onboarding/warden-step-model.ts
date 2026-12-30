/**
 * The Warden's first-run page, worked out without a browser: the three answers and what each is FOR, what each writes to
 * `warden.yaml`, the small model it suggests by name, the daily limit, and the one plain line about what waits for the owner.
 *
 * The three cards are cumulative, in the order they cost: the rules alone are free; Jev adds a cheap guard that tells a stuck
 * ferret from a slow one; the LLM Warden adds a read-only look at every flag Jev passed on, finds out why and gets the
 * ferret going. The full one is marked "Recommended" and NOTHING that costs money is ever picked for the person: the page
 * opens on the card the settings already spell (the free one on a new machine). An answer writes ONLY its own keys, so
 * nothing else the person (or a hand edit) put in the file moves, and a key goes to the secret store, never into the file.
 */

import { DEFAULT_WARDEN_CONFIG, type WardenAccount, type WardenConfig, type WardenConfigPatch } from '../../wire.ts';

export type WardenChoice = 'rules' | 'jev' | 'llm';

export interface WardenChoiceCopy {
  readonly id: WardenChoice;
  readonly title: string;
  /** What it costs, one short line, from the machine's own limits (the defaults before it says otherwise). */
  readonly cost: (caps: DailyCaps) => string;
  /** What it is FOR, one line. */
  readonly use: string;
  /** The one card marked "Recommended". Marking it picks nothing. */
  readonly recommended?: true;
}

export const WARDEN_CHOICES: readonly WardenChoiceCopy[] = [
  {
    id: 'rules',
    title: 'Rules only',
    cost: () => 'Free.',
    use: 'Rules see that a ferret stands still.',
  },
  {
    id: 'jev',
    title: '+ Jev',
    cost: caps => `Up to ${dollars(caps.jevUsdPerDay)} a day.`,
    use: 'Jev tells a stuck ferret from a slow one.',
  },
  {
    id: 'llm',
    title: '+ LLM investigation',
    cost: caps => `Up to ${dollars(caps.investigationUsdPerDay)} a day.`,
    use: 'The LLM Warden finds out why and gets it going.',
    recommended: true,
  },
];

/** The two daily limits the cards name: the machine's own (`GET /v1/warden/config`), never a number written here. */
export type DailyCaps = Pick<WardenConfig['caps'], 'jevUsdPerDay' | 'investigationUsdPerDay'>;

/** Whole dollars bare, the rest with cents: 2 is "$2", 0.5 is "$0.50". */
export const dollars = (usd: number): string => `$${Number.isInteger(usd) ? usd : usd.toFixed(2)}`;

/** What the card's one sentence says: what it is for, then what it costs. The limits are the machine's (the defaults when no file says). */
export const choiceLine = (copy: WardenChoiceCopy, caps: DailyCaps = DEFAULT_WARDEN_CONFIG.caps): string =>
  `${copy.use} ${copy.cost(caps)}`;

/** The layers each answer turns on. */
const LAYERS: Readonly<Record<WardenChoice, { readonly jev: boolean; readonly llm: boolean }>> = {
  rules: { jev: false, llm: false },
  jev: { jev: true, llm: false },
  llm: { jev: true, llm: true },
};

/** Whether an answer sends anything to a service that charges (Jev and the LLM Warden do; the rules never do). */
export const choiceSpends = (choice: WardenChoice): boolean => choice !== 'rules';

/** What the person chose for the LLM Warden: the runtime (`agent`), its model (absent = the runtime's own default) and the daily limit. */
export interface WardenLlmPick {
  /** Absent: the machine's own default login stands (nothing is written for the account). */
  readonly agent?: string | undefined;
  readonly model?: string | undefined;
  /** US dollars a day (`caps.investigationUsdPerDay`). */
  readonly dailyUsd: number;
}

/** The most a limit typed here may be: the machine's own bound (it refuses a daily cap above 100). */
const MAX_DAILY_USD = 100;

/** The limit as a number, or why it is not one. Whole cents only. */
export const parseDailyLimit = (
  typed: string,
): { readonly ok: true; readonly usd: number } | { readonly ok: false; readonly why: string } => {
  const text = typed.trim().replace(/^\$/u, '');
  if (!/^\d+(\.\d{1,2})?$/u.test(text)) return { ok: false, why: 'Type a number of dollars, like 2 or 0.50.' };
  const usd = Number(text);
  if (usd <= 0) return { ok: false, why: 'The limit must be more than 0.' };
  if (usd > MAX_DAILY_USD) return { ok: false, why: `The limit can be at most $${MAX_DAILY_USD} a day.` };
  return { ok: true, usd };
};

/** What the page writes for an answer, and the settings it is written against (the version in effect). */
export interface PatchInput {
  /** The LLM pick, when the card is the LLM one and an account is chosen. */
  readonly llm?: WardenLlmPick | undefined;
  /** The settings in effect now (the defaults when there is no file): a key that already holds the value is not written again. */
  readonly base?: Pick<WardenConfig, 'enabled' | 'accounts' | 'caps' | 'layers'> | undefined;
  /** There is no `warden.yaml` yet: the first answer also writes the switch, so the machine that answered has a file. */
  readonly fresh?: boolean | undefined;
}

const sameAccounts = (left: readonly WardenAccount[], right: readonly WardenAccount[]): boolean =>
  left.length === right.length &&
  left.every((account, index) => account.agent === right[index]?.agent && account.model === right[index]?.model);

/**
 * The smallest PATCH an answer needs: the two layers always, and the Warden's switch when there is no file yet or the file
 * says it is off (a card is a person asking for the Warden). For the LLM card with an account chosen, also the `accounts` list
 * (the chosen one first, the others kept in their order) and `caps.investigationUsdPerDay`, each only when it differs from what
 * is in effect. Never `jev` (naming the key rides `nameJevKey`), never a key.
 */
export const patchFor = (choice: WardenChoice, input: PatchInput = {}): WardenConfigPatch => {
  const { llm, base, fresh } = input;
  // A layer pair the file already holds is not written again: a page opened and saved untouched writes nothing new.
  const sameLayers =
    fresh !== true &&
    base?.layers !== undefined &&
    base.layers.jev === LAYERS[choice].jev &&
    base.layers.llm === LAYERS[choice].llm;
  const patch: Record<string, unknown> = {
    ...(fresh === true || base?.enabled === false ? { enabled: true } : {}),
    ...(sameLayers ? {} : { layers: { ...LAYERS[choice] } }),
  };
  if (choice !== 'llm' || llm === undefined) return patch as WardenConfigPatch;
  if (llm.agent !== undefined) {
    const chosen: WardenAccount =
      llm.model === undefined ? { agent: llm.agent } : { agent: llm.agent, model: llm.model };
    const accounts = [chosen, ...(base?.accounts ?? []).filter(account => account.agent !== llm.agent)];
    if (base === undefined || !sameAccounts(accounts, base.accounts)) patch.accounts = accounts;
  }
  if (base === undefined || base.caps.investigationUsdPerDay !== llm.dailyUsd) {
    patch.caps = { investigationUsdPerDay: llm.dailyUsd };
  }
  return patch as WardenConfigPatch;
};

/** Which card the settings in effect already spell: the highest layer that is on. */
export const choiceOf = (config: Pick<WardenConfig, 'layers'>): WardenChoice =>
  config.layers.llm ? 'llm' : config.layers.jev ? 'jev' : 'rules';

/**
 * The line the page says, in plain words, when an answer may wait for the owner. The machine holds an edit that LOOSENS spend
 * or authority until the owner confirms it, so turning a paid layer on, or raising the daily limit, can wait; the Warden then
 * goes on with what is in effect. Nothing for the free card, and nothing for a card that is already on with the same limit.
 */
export const heldLine = (
  choice: WardenChoice,
  base: Pick<WardenConfig, 'layers' | 'caps'> | undefined,
  dailyUsd: number | undefined,
): string | undefined => {
  if (!choiceSpends(choice)) return undefined;
  const turnsOn =
    base === undefined || (LAYERS[choice].jev && !base.layers.jev) || (LAYERS[choice].llm && !base.layers.llm);
  const raises =
    choice === 'llm' && base !== undefined && dailyUsd !== undefined && dailyUsd > base.caps.investigationUsdPerDay;
  if (!turnsOn && !raises) return undefined;
  const what = raises && !turnsOn ? 'Raising the daily limit' : 'Turning this on';
  return `${what} can wait for your OK on this machine. Until you give it, the Warden goes on with what it has now.`;
};

/** What a runtime's models look like to the suggestion: the catalog's id, label and tier. */
export interface SuggestableModel {
  readonly id: string;
  readonly available: boolean;
  readonly label?: string | undefined;
  readonly tier?: 'best' | 'balanced' | 'fast' | undefined;
}

/** Words in a model's name that mark a small one, when its catalog says no tier. */
const SMALL_NAME = /\b(haiku|flash|mini|nano|lite|small|fast)\b/iu;
/** Words that mark the largest, which is never suggested whatever else is true. */
const LARGEST_NAME = /\b(opus|ultra|max|pro|large)\b/iu;

/**
 * The model to suggest for an investigation, by NAME, from the runtime's own list: the smallest class first (the catalog's
 * `fast` tier, then a name like haiku, flash or mini), then a `balanced` one. NEVER the largest: a `best` tier or a name that
 * says opus, ultra or pro is passed over, and when nothing smaller is listed there is no suggestion (the runtime's own default
 * stands). Only models that can be used now are considered. The first match in the list wins, so the answer does not move.
 */
export const suggestSmallModel = (models: readonly SuggestableModel[]): string | undefined => {
  const usable = models.filter(model => model.available && model.tier !== 'best');
  const nameOf = (model: SuggestableModel): string => `${model.id} ${model.label ?? ''}`;
  const small =
    usable.find(model => model.tier === 'fast') ??
    usable.find(
      model => model.tier === undefined && SMALL_NAME.test(nameOf(model)) && !LARGEST_NAME.test(nameOf(model)),
    ) ??
    usable.find(model => model.tier === 'balanced' && !LARGEST_NAME.test(nameOf(model)));
  return small?.id;
};

/**
 * What `GET /v1/config/file` says about `warden.yaml` that this page needs: whether the file is on the machine. (The
 * route also returns the text and a state; the page never reads either, so nothing in them can reach a card.)
 */
export interface WardenFileRead {
  readonly exists: boolean;
}

/** What a machine with nothing set would spend: the numbers the cards show while the file cannot be read (and say so). */
export const USUAL_CAPS: DailyCaps = DEFAULT_WARDEN_CONFIG.caps;
/** What Next says when the file cannot be read and the pick would change it: a write edits a file it cannot read, so it is not made. */
export const UNREADABLE_SAVE_LINE =
  'Nothing is saved: warden.yaml cannot be read, and saving would write over it. Fix the file first, then try again, or press Skip for now. The file is left as it is.';
export const FILE_READABLE_AGAIN_LINE =
  'warden.yaml can be read again, so this page is read again and your choice is cleared. Choose again, then press Next.';
export const UNREADABLE_FILE_LINE =
  'Ferretry cannot read warden.yaml right now, so your own limits are not shown. The usual daily limits are shown instead. Fix the file in Settings, or press Skip for now.';

/**
 * Whether `warden.yaml` is on the machine. That says nothing about whether a PERSON answered: the setup's own default writes
 * the file too. Who answered is the record in the machine home (`setup-record.ts`).
 */
export const wardenFileExists = (read: WardenFileRead): boolean => read.exists;
