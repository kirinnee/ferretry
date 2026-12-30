/**
 * The Warden's question block of `daemon setup`: how much help the Warden gets, asked ONE QUESTION AT A TIME with the free
 * answer as the default (nothing that costs money is ever picked for the person).
 *
 *   rules only      free; sees that a ferret stands still
 *   + Jev           tells a stuck ferret from a slow one (needs a Jev key)
 *   + LLM Warden    finds out why and gets it going (needs the key and one of the machine's accounts)
 *
 * It edits nothing by hand. `warden.yaml` changes through ONE `PATCH /v1/warden/config` of only the keys that differ (the daemon
 * holds an edit that loosens spend for the owner and says so in `held`, which is a result and never an error). The Jev key
 * goes through the secret store (`POST /v1/secrets`) and never anywhere else: it is read by `OnboardPrompt.askSecret` (no
 * echo), held in one local until that one request, and dropped. It is in no argv, no output line, no JSON and no message
 * (a daemon sentence that happens to repeat it is scrubbed). `warden.yaml` only ever gets the reference `nameJevKey` writes.
 *
 * The Warden's own schemas are not imported: Warden's package depends on this one (its first-run page), so only the few keys
 * read here are parsed, loosely, from the answers.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  harnessName,
  type RuntimeModelChoice,
  RuntimeCatalogSchema,
  type RuntimeView,
} from '@ferretry/plugin-runtimes/contract';
import { z } from 'zod';
import type { OnboardPrompt } from './ports.ts';
import type { SetupDeps, SetupFlags } from './setup.ts';

const ROUTES = {
  file: 'GET /v1/config/file',
  config: 'GET /v1/warden/config',
  patch: 'PATCH /v1/warden/config',
  secrets: 'GET /v1/secrets',
  putSecret: 'POST /v1/secrets',
  runtimes: 'GET /v1/runtimes',
  answer: 'PUT /v1/warden/setup-answer',
} as const;

const WARDEN_FILE = 'warden.yaml';
/** The secret the manifest of Warden declares; `nameJevKey` writes the matching reference, so the name is never typed twice. */
const JEV_SECRET = 'JEV_API_KEY';
/** A question that is not understood is asked this many times, then the answer in its brackets is taken. */
const TRIES = 3;

const FileSchema = z.looseObject({ exists: z.boolean() });
const WardenAccountSchema = z.looseObject({ agent: z.string(), model: z.string().optional() });
const WardenViewSchema = z.looseObject({
  config: z.looseObject({
    enabled: z.boolean(),
    layers: z.looseObject({ jev: z.boolean(), llm: z.boolean() }),
    caps: z.looseObject({ jevUsdPerDay: z.number(), investigationUsdPerDay: z.number() }),
    accounts: z.array(WardenAccountSchema),
  }),
  jevKey: z.enum(['named', 'not_named']).optional(),
  /** `true` while `warden.yaml` cannot be read and no good copy is in effect: the numbers in `config` are the machine's fail-closed ones. */
  unreadable: z.literal(true).optional(),
});
const SecretNamesSchema = z.looseObject({ secrets: z.array(z.looseObject({ name: z.string() })) });
const ReplySchema = z.looseObject({ held: z.array(z.string()).optional() });

type WardenChoice = 'rules' | 'jev' | 'llm';
interface WardenAccount {
  readonly agent: string;
  readonly model?: string;
}
interface WardenCurrent {
  readonly enabled: boolean;
  readonly layers: { readonly jev: boolean; readonly llm: boolean };
  readonly caps: { readonly investigationUsdPerDay: number };
  readonly accounts: readonly WardenAccount[];
}
/** The one PATCH body: only the keys that change, and `nameJevKey` when the reference must be named in the same write. */
interface WardenPatch {
  readonly enabled?: true;
  readonly layers?: { readonly jev?: boolean; readonly llm?: boolean };
  readonly caps?: { readonly investigationUsdPerDay: number };
  readonly accounts?: readonly WardenAccount[];
  readonly nameJevKey?: true;
}

/** The layers each answer turns on: the LLM look reads what Jev passed on, so it needs both. */
const LAYERS: Readonly<Record<WardenChoice, { readonly jev: boolean; readonly llm: boolean }>> = {
  rules: { jev: false, llm: false },
  jev: { jev: true, llm: false },
  llm: { jev: true, llm: true },
};

const TITLE: Readonly<Record<WardenChoice, string>> = {
  rules: 'rules only',
  jev: 'rules and Jev',
  llm: 'rules, Jev and the LLM Warden',
};

/** An amount the way the page says it: `$0.50`, `$2`. */
export const dollars = (value: number): string => (Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`);

/** What the settings in effect already spell: the highest layer that is on (the same reading as the page's). */
const choiceNow = (layers: { readonly jev: boolean; readonly llm: boolean }): WardenChoice =>
  layers.llm ? 'llm' : layers.jev ? 'jev' : 'rules';

const NUMBER: Readonly<Record<WardenChoice, string>> = { rules: '1', jev: '2', llm: '3' };

/**
 * The answer to "which of the three". An empty answer is what STANDS now (the free one on a new machine): Enter all the way changes
 * nothing. 3 is only taken when it was offered (an account that can run), though Enter on a machine whose LLM layer is on keeps it.
 */
export function parseChoice(
  answer: string,
  llmOffered: boolean,
  current: WardenChoice = 'rules',
): WardenChoice | undefined {
  const word = answer.trim().toLowerCase();
  if (word === '') return current;
  if (word === '1' || word === 'rules') return 'rules';
  if (word === '2' || word === 'jev') return 'jev';
  if (llmOffered && (word === '3' || word === 'llm')) return 'llm';
  return undefined;
}

/** A daily limit in dollars: a number above 0 and up to 100 (the daemon's own bounds); `$` is allowed in front. */
export function parseLimit(answer: string, current: number): number | undefined {
  const word = answer.trim().replace(/^\$/u, '');
  if (word === '') return current;
  if (!/^\d+(\.\d+)?$/u.test(word)) return undefined;
  const value = Number(word);
  return value > 0 && value <= 100 ? value : undefined;
}

/** The runtimes an investigation can run on: the ones that can launch now and are not switched off. */
export const availableAccounts = (runtimes: readonly RuntimeView[]): RuntimeView[] =>
  runtimes.filter(runtime => runtime.launch.available && runtime.disabled === undefined);

/**
 * The small model to suggest for an account, by the catalog's own tier: `fast`, else `balanced`, never `best`. An account
 * whose login has no catalog (or no such tier) gets no suggestion, and nothing is written: it starts on its own default.
 */
export function suggestModel(runtime: RuntimeView): RuntimeModelChoice | undefined {
  const usable = (runtime.models?.choices ?? []).filter(choice => choice.available);
  return usable.find(choice => choice.tier === 'fast') ?? usable.find(choice => choice.tier === 'balanced');
}

/** The runtime's own name as the person knows it. */
const nameOf = (runtime: RuntimeView): string => runtime.label ?? runtime.name;

/**
 * What to PATCH so the file says `choice`, and only that. A machine with no `warden.yaml` gets the Warden on and both layers
 * written (so the file records that somebody chose); one that has it gets only what differs. The account asked for goes first in
 * `accounts` and the ones already there stay after it.
 */
export function buildPatch(input: {
  readonly current: WardenCurrent;
  readonly fileExists: boolean;
  readonly choice: WardenChoice;
  readonly account: WardenAccount | undefined;
  readonly limit: number | undefined;
  readonly nameKey: boolean;
}): WardenPatch {
  const { current, fileExists, choice, account, limit, nameKey } = input;
  const want = LAYERS[choice];
  const layers = fileExists
    ? {
        ...(current.layers.jev === want.jev ? {} : { jev: want.jev }),
        ...(current.layers.llm === want.llm ? {} : { llm: want.llm }),
      }
    : { ...want };
  const accounts =
    choice === 'llm' && account !== undefined
      ? [account, ...current.accounts.filter(known => known.agent !== account.agent)]
      : undefined;
  const sameAccounts =
    accounts === undefined ||
    (accounts.length === current.accounts.length &&
      accounts.every(
        (each, index) => each.agent === current.accounts[index]?.agent && each.model === current.accounts[index]?.model,
      ));
  return {
    ...(!fileExists || !current.enabled ? { enabled: true as const } : {}),
    ...(Object.keys(layers).length === 0 ? {} : { layers }),
    ...(choice === 'llm' && limit !== undefined && limit !== current.caps.investigationUsdPerDay
      ? { caps: { investigationUsdPerDay: limit } }
      : {}),
    ...(accounts === undefined || sameAccounts ? {} : { accounts }),
    ...(nameKey ? { nameJevKey: true as const } : {}),
  };
}

const scrubbed = (text: string, secret: string): string => (secret === '' ? text : text.split(secret).join('(hidden)'));

const isYes = (answer: string): boolean => ['y', 'yes'].includes(answer.trim().toLowerCase());

/** A question asked until it is understood; after {@link TRIES} the answer in its brackets is taken. */
async function askUntil<T>(
  prompt: OnboardPrompt,
  say: (text: string) => void,
  question: string,
  parse: (answer: string) => T | undefined,
  complaint: string,
  fallback: T,
): Promise<T> {
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const value = parse(await prompt.ask(question));
    if (value !== undefined) return value;
    say(complaint);
  }
  say('That was not understood, so the answer in the brackets is taken.');
  return fallback;
}

/** Whether the secret store already holds a Jev key. A store that cannot be listed reads as none: the store's own refusal says why when the key is put. */
async function keyStored(client: PluginClient): Promise<boolean> {
  try {
    return SecretNamesSchema.parse(await client.call(ROUTES.secrets)).secrets.some(
      secret => secret.name === JEV_SECRET,
    );
  } catch {
    return false;
  }
}

/** What was typed for the key (empty = none) and whether a key is there to use. */
interface KeyAnswer {
  readonly typed: string;
  readonly available: boolean;
}

async function askKey(
  deps: SetupDeps,
  prompt: OnboardPrompt,
  flags: SetupFlags,
  say: (text: string) => void,
): Promise<KeyAnswer> {
  const stored = await keyStored(deps.client);
  if (flags.dryRun) {
    say('A dry run does not ask for the Jev key.');
    return { typed: '', available: true };
  }
  if (prompt.askSecret === undefined) {
    if (!stored)
      say(
        'This terminal cannot hide what you type, so the Jev key was not asked for. Add it in the app; until then the Warden stays on rules.',
      );
    return { typed: '', available: stored };
  }
  const typed = (
    await prompt.askSecret(
      stored
        ? 'Paste a new Jev key (hidden), or press Enter to keep the one that is stored:'
        : 'Paste your Jev key (hidden), or press Enter to skip:',
    )
  ).trim();
  if (typed === '' && !stored)
    say(
      `No Jev key, so the Warden stays on rules. Run \`${deps.bin} daemon setup\` again to add one, or add it in the app.`,
    );
  return { typed, available: typed !== '' || stored };
}

/**
 * The account, its model and the daily limit: what the LLM Warden runs on and may spend. A machine that already names an account
 * begins from it and ITS model (Enter keeps them); only a machine with none is given a suggestion. An account that cannot run now
 * is kept as it is, said once, never swapped.
 */
async function askLlm(
  prompt: OnboardPrompt,
  say: (text: string) => void,
  accounts: readonly RuntimeView[],
  currentLimit: number,
  configured: WardenAccount | undefined,
  llmOn: boolean,
): Promise<{ account: WardenAccount | undefined; limit: number }> {
  const askLimit = async (): Promise<number> =>
    await askUntil(
      prompt,
      say,
      `Daily limit for the LLM Warden, in dollars [${dollars(currentLimit)}]:`,
      answer => parseLimit(answer, currentLimit),
      'Please answer a number above 0 and up to 100.',
      currentLimit,
    );
  // The LLM layer is ON and no list is named: the investigation runs on the machine's own default login. That stands (an empty list is not "nobody chose").
  if (configured === undefined && llmOn) {
    if (accounts.length === 0) {
      say("The LLM Warden uses this machine's default login, and no other account can run now. It stays as it is.");
      return { account: undefined, limit: await askLimit() };
    }
    const keepDefault = await askUntil<boolean>(
      prompt,
      say,
      "The LLM Warden uses this machine's default login. Keep that? [Y/n]",
      answer => {
        const word = answer.trim().toLowerCase();
        if (word === '' || word === 'y' || word === 'yes') return true;
        return word === 'n' || word === 'no' ? false : undefined;
      },
      'Please answer y or n.',
      true,
    );
    if (keepDefault) return { account: undefined, limit: await askLimit() };
  }
  if (configured !== undefined && !accounts.some(runtime => runtime.wrapper === configured.agent)) {
    say(`The account ${configured.agent} cannot run now. It stays as it is: nothing is swapped.`);
    return { account: configured, limit: await askLimit() };
  }
  const first = Math.max(
    0,
    accounts.findIndex(runtime => runtime.wrapper === configured?.agent),
  );
  say(
    [
      'Which account should the LLM Warden use?',
      ...accounts.map((runtime, index) => `  ${index + 1}) ${nameOf(runtime)} (${harnessName(runtime.harness)})`),
    ].join('\n'),
  );
  const runtime = await askUntil(
    prompt,
    say,
    `Number [${first + 1}]:`,
    answer => {
      const word = answer.trim();
      if (word === '') return accounts[first];
      return /^\d+$/u.test(word) ? accounts[Number(word) - 1] : undefined;
    },
    `Please answer a number from 1 to ${accounts.length}.`,
    accounts[first] as RuntimeView,
  );
  const standing = runtime.wrapper === configured?.agent ? configured : undefined;
  const suggestion = suggestModel(runtime);
  let model: string | undefined;
  if (standing !== undefined) {
    // The model that stands (or the account's own default, when none is named): Enter keeps it.
    const known = (runtime.models?.choices ?? []).find(choice => choice.id === standing.model);
    const shown = standing.model === undefined ? "the account's own default" : (known?.label ?? standing.model);
    const choices = (runtime.models?.choices ?? []).filter(choice => choice.available);
    const custom = runtime.models?.catalog.customIds === true;
    const answer = await askUntil<{ id: string | undefined }>(
      prompt,
      say,
      `Model [${shown}] (Enter keeps it, or type another id, or "none" for the account's own default):`,
      typed => {
        const word = typed.trim();
        if (word === '') return { id: standing.model };
        if (word.toLowerCase() === 'none') return { id: undefined };
        const found = choices.find(choice => choice.id === word || choice.label.toLowerCase() === word.toLowerCase());
        if (found !== undefined) return { id: found.id };
        return custom ? { id: word } : undefined;
      },
      `${nameOf(runtime)} does not offer that model.`,
      { id: standing.model },
    );
    model = answer.id;
  } else if (suggestion === undefined)
    say(`No small model is listed for ${nameOf(runtime)}, so the Warden uses that account's own default.`);
  else {
    const choices = (runtime.models?.choices ?? []).filter(choice => choice.available);
    const custom = runtime.models?.catalog.customIds === true;
    const answer = await askUntil<{ id: string | undefined }>(
      prompt,
      say,
      `Model [${suggestion.label}] (Enter takes it, or type another id, or "none" for the account's own default):`,
      typed => {
        const word = typed.trim();
        if (word === '') return { id: suggestion.id };
        if (word.toLowerCase() === 'none') return { id: undefined };
        const found = choices.find(choice => choice.id === word || choice.label.toLowerCase() === word.toLowerCase());
        if (found !== undefined) return { id: found.id };
        return custom ? { id: word } : undefined;
      },
      `${nameOf(runtime)} does not offer that model.`,
      { id: suggestion.id },
    );
    model = answer.id;
  }
  const limit = await askLimit();
  return { account: { agent: runtime.wrapper, ...(model === undefined ? {} : { model }) }, limit };
}

/** What a person answered, kept by the machine (the Warden's own record): a record that cannot be written costs only a second offer. */
async function recordAnswer(client: PluginClient, answer: 'saved' | 'skipped' | 'declined'): Promise<void> {
  await client.call(ROUTES.answer, { body: { answer } }).catch(() => undefined);
}

/**
 * The block, after the runtimes are named and applied. Returns the exit code: 0 when the Warden was set, left alone or
 * is waiting for the owner's OK; 1 with the daemon's own words when a call was refused.
 */
export async function askWarden(deps: SetupDeps, prompt: OnboardPrompt, flags: SetupFlags): Promise<number> {
  const { client, out } = deps;
  // With --json stdout is the one JSON document; everything said to the person goes to the other stream.
  const say = (text: string): void => (flags.json ? out.warn(text) : out.report(text));
  let exists: boolean;
  try {
    exists = FileSchema.parse(await client.call(ROUTES.file, { query: { path: WARDEN_FILE } })).exists;
  } catch {
    say(
      `The Warden's settings could not be read, so it was not asked about. Run \`${deps.bin} daemon setup\` again later.`,
    );
    return 0;
  }
  if (exists && !isYes(await prompt.ask('Change how the Warden helps? [y/N]'))) {
    // A person's No: the machine's record says so, and the app's one quiet offer never comes for it.
    if (!flags.dryRun) await recordAnswer(client, 'declined');
    return 0;
  }

  let typed = '';
  let keyWritten = false;
  try {
    const view = WardenViewSchema.parse(await client.call(ROUTES.config));
    if (view.unreadable === true) {
      // A file the machine cannot read is never written over by a setup: what the owner wrote in it stays as it is.
      say(
        `warden.yaml cannot be read right now, so nothing was asked and nothing was changed. Fix the file, then run \`${deps.bin} daemon setup\` again.`,
      );
      return 0;
    }
    const accounts = availableAccounts(RuntimeCatalogSchema.parse(await client.call(ROUTES.runtimes)).runtimes);
    const { caps } = view.config;
    say(
      [
        'How should the Warden help?',
        '  1) Rules only (free): sees that a ferret stands still.',
        `  2) + Jev (${dollars(caps.jevUsdPerDay)} a day): tells a stuck ferret from a slow one. Jev gets the end of the ferret's screen and a short note from the Warden, every stored secret masked, sent to TypeSafe AI.`,
        accounts.length === 0
          ? '  3) + LLM investigation: needs an account that is ready to launch, and none is, so it is not offered yet.'
          : `  3) + LLM investigation (${dollars(caps.investigationUsdPerDay)} a day, recommended): finds out why a ferret is stuck and gets it going, on one of your accounts.`,
      ].join('\n'),
    );
    const standing = choiceNow(view.config.layers);
    let choice = await askUntil<WardenChoice>(
      prompt,
      say,
      `Pick 1, 2 or 3 [${NUMBER[standing]}]:`,
      answer => parseChoice(answer, accounts.length > 0, standing),
      accounts.length > 0 ? 'Please answer 1, 2 or 3.' : 'Please answer 1 or 2.',
      standing,
    );

    let keyAvailable = false;
    let skippedKey = false;
    if (choice !== 'rules') {
      const key = await askKey(deps, prompt, flags, say);
      typed = key.typed;
      keyAvailable = key.available;
      // A machine that already runs this way keeps it when no key can be looked at here: Enter all the way changes nothing.
      if (!keyAvailable && choice !== standing) {
        choice = 'rules';
        skippedKey = true;
      }
    }
    const llm =
      choice === 'llm'
        ? await askLlm(
            prompt,
            say,
            accounts,
            caps.investigationUsdPerDay,
            view.config.accounts[0],
            view.config.layers.llm,
          )
        : undefined;

    const patch = buildPatch({
      current: view.config,
      fileExists: exists,
      choice,
      account: llm?.account,
      limit: llm?.limit,
      nameKey: choice !== 'rules' && keyAvailable && view.jevKey !== 'named',
    });
    const result = (held: readonly string[], changed: boolean) => ({
      warden: {
        choice,
        dryRun: flags.dryRun,
        changed,
        jevKey: choice === 'rules' ? 'not used' : keyAvailable ? 'in the secret store' : 'none',
        ...(llm === undefined ? {} : { account: llm.account, dailyLimitUsd: llm.limit }),
        held,
      },
    });
    if (flags.dryRun) {
      say(`Dry run: the Warden would be set to ${TITLE[choice]}. Nothing was changed.`);
      if (flags.json) out.report(JSON.stringify(result([], false), null, 2));
      return 0;
    }

    if (typed !== '') {
      await client.call(ROUTES.putSecret, { body: { name: JEV_SECRET, value: typed } });
      keyWritten = true;
      say('Your Jev key is in the secret store. It is never shown again.');
    }
    if (Object.keys(patch).length === 0) {
      await recordAnswer(client, skippedKey ? 'skipped' : 'saved');
      say(`The Warden already works this way (${TITLE[choice]}). Nothing to change.`);
      if (flags.json) out.report(JSON.stringify(result([], false), null, 2));
      return 0;
    }
    const held = ReplySchema.parse(await client.call(ROUTES.patch, { body: patch })).held ?? [];
    await recordAnswer(client, skippedKey ? 'skipped' : 'saved');
    if (held.length > 0)
      say(
        [
          'Waiting for your OK on the machine:',
          ...held.map(sentence => `  • ${sentence}`),
          'Until you confirm there, the Warden stays as it was.',
        ].join('\n'),
      );
    else say(`The Warden is set to ${TITLE[choice]}.`);
    if (flags.json) out.report(JSON.stringify(result(held, held.length === 0), null, 2));
    return 0;
  } catch (error: unknown) {
    if (!(error instanceof Error)) throw error;
    out.warn(
      `${keyWritten ? 'Your Jev key is stored, but the Warden settings were not changed' : 'The Warden settings were not changed'}: ${scrubbed(error.message, typed)}`,
    );
    return 1;
  } finally {
    typed = '';
  }
}
