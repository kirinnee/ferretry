/**
 * One change to a login, from a click to the machine: stage ONE intent at Logins' own route
 * (`POST /v1/logins/changes`), which writes nothing and answers with its preview, then apply exactly that change
 * (`POST /v1/logins/changes/:changeId/apply`). A caller off the machine confirms with a passkey step-up: the daemon
 * refuses the request, the carrier asks for the passkey and sends the same request once more, so neither call needs
 * anything extra from this module.
 *
 * Nothing throws: each call answers `applied` or `refused`, and a refusal is ONE sentence a person can read, in the
 * daemon's own words where it gave some. The change is the daemon's to derive: a caller names an intent, never a file.
 */
import { daemonOfClient } from '@ferretry/app';
import { type ChangeAuthority, useChangeAuthority } from '@ferretry/app/ui';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  type LoginChange,
  type LoginChangeOutcome,
  LoginChangeOutcomeSchema,
  LoginChangeSchema,
  type LoginChangeView,
  LoginChangeViewSchema,
  type LoginView,
} from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from './client.ts';
import { readLogins } from './logins-api.ts';

const STAGE_ROUTE = 'POST /v1/logins/changes' as const;
const APPLY_ROUTE = 'POST /v1/logins/changes/:changeId/apply' as const;
const DISCARD_ROUTE = 'DELETE /v1/logins/changes/:changeId' as const;

/** What a person reads when the change they pressed is no longer held (expired, or given back). */
export const CHANGE_GONE_SENTENCE = 'That change is no longer waiting. Press it again.';

/** Give a staged change back (closed passkey window, closed card). Best effort: it expires by itself when this cannot be said. */
const discardLoginChange = async (client: LoginsClient, changeId: string): Promise<void> => {
  try {
    await client.call(DISCARD_ROUTE, { params: { changeId } });
  } catch {
    // the change is held at most its own time to live
  }
};

/** Stage one change. Nothing is written: the answer is the preview a person approves. */
const stageLoginChange = async (client: LoginsClient, change: LoginChange): Promise<LoginChangeView> =>
  LoginChangeViewSchema.parse(await client.call(STAGE_ROUTE, { body: LoginChangeSchema.parse(change) }));

/** Apply exactly the change that was previewed. */
const applyLoginChange = async (client: LoginsClient, changeId: string, key?: string): Promise<LoginChangeOutcome> =>
  LoginChangeOutcomeSchema.parse(
    await client.call(APPLY_ROUTE, { params: { changeId }, body: key === undefined ? {} : { key } }),
  );

type ChangeResult =
  | { readonly kind: 'applied'; readonly staged: LoginChangeView; readonly outcome: LoginChangeOutcome }
  | { readonly kind: 'refused'; readonly sentence: string };

type StageResult =
  | { readonly kind: 'staged'; readonly staged: LoginChangeView }
  | Extract<ChangeResult, { kind: 'refused' }>;

const HELD_START = 'Not in effect yet, it waits for your OK: ';
const heldSentence = (sentences: readonly string[]): string => `${HELD_START}${sentences.join('; ')}.`;

/** Goes up each time something that waited in the logins' files is answered: a sentence about waiting then ends. */
export const LoginAnswers = createContext(0);

/** An add cannot open a login that is still held. Existing editors need the held outcome to wipe typed fields. */
function changeResult(staged: LoginChangeView, outcome: LoginChangeOutcome): ChangeResult {
  return outcome.outcome === 'held' && staged.change.kind === 'login.add'
    ? { kind: 'refused', sentence: heldSentence(outcome.sentences) }
    : { kind: 'applied', staged, outcome };
}

/** What a finished change says to the person: nothing for a plain apply, the owner's hold or a failed sign-out otherwise. */
function outcomeSentence(outcome: LoginChangeOutcome): string | null {
  switch (outcome.outcome) {
    case 'applied':
    case 'signed-out':
      return null;
    case 'held':
      return heldSentence(outcome.sentences);
    case 'sign-out-failed':
      return `Could not sign out: ${outcome.reason}`;
  }
}

export interface LoginChanges {
  /** `null` while it is being read. */
  readonly authority: ChangeAuthority | null;
  readonly busy: boolean;
  /** The last refusal, as one sentence, or `null`. */
  readonly refusal: string | null;
  /** Stage and apply one change. `key`: the new key it names, sent with the apply alone and kept nowhere. */
  readonly apply: (change: LoginChange, key?: string) => Promise<ChangeResult>;
  /** Stage only, for a confirm card that shows the daemon's consequences first. */
  readonly stage: (change: LoginChange) => Promise<StageResult>;
  /** Apply a change {@link stage} returned. */
  readonly applyStaged: (staged: LoginChangeView) => Promise<ChangeResult>;
  /** Give back a change {@link stage} returned and nobody will apply (the person kept the login). */
  readonly discard: (staged: LoginChangeView) => Promise<void>;
  readonly clear: () => void;
  /** Show a sentence the caller worded where a change's refusal shows. */
  readonly refuse: (sentence: string) => void;
  /** The daemon this machine's client is bound to, which a contributed panel is addressed through. */
  readonly daemon?: string | undefined;
  /** One login as the daemon lists it now, or `undefined` when it cannot be read or is gone. Never throws. */
  readonly readLogin?: (id: string) => Promise<LoginView | undefined>;
}

/** The change state for one machine. The client is per daemon, so another machine is another client. */
export function useLoginChanges(client: LoginsClient): LoginChanges {
  const authority = useChangeAuthority(client);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const answers = useContext(LoginAnswers);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `answers` is the moment, not a value the effect reads
  useEffect(() => setRefusal(now => (now?.startsWith(HELD_START) === true ? null : now)), [answers]);

  const run = useCallback(
    async <R extends ChangeResult | StageResult>(
      work: () => Promise<R>,
    ): Promise<R | Extract<ChangeResult, { kind: 'refused' }>> => {
      setBusy(true);
      setRefusal(null);
      try {
        const result = await work();
        if (result.kind === 'refused') setRefusal(result.sentence);
        else if ('outcome' in result) setRefusal(outcomeSentence(result.outcome));
        return result;
      } catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
        const sentence =
          code === 'grant_step_up_required'
            ? 'Waiting for your confirmation. Try again and confirm with your passkey. If this device cannot confirm, finish from a device with a passkey for this machine, or at the machine with fy login.'
            : code === 'login_change_unknown' || code === 'login_change_expired'
              ? CHANGE_GONE_SENTENCE
              : refusalSentence(error);
        setRefusal(sentence);
        return { kind: 'refused', sentence };
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const applyStaged = useCallback(
    (staged: LoginChangeView): Promise<ChangeResult> =>
      run(async () => changeResult(staged, await applyLoginChange(client, staged.id))),
    [client, run],
  );

  return {
    authority,
    busy,
    refusal,
    apply: (change, key) =>
      run(async () => {
        const staged = await stageLoginChange(client, change);
        try {
          return changeResult(staged, await applyLoginChange(client, staged.id, key));
        } catch (error) {
          // A refused apply or a closed passkey window leaves the staged change held until it expires: give it back at once.
          // Not awaited: the person is told first, and a connection that broke at the apply must not keep the page busy.
          void discardLoginChange(client, staged.id);
          throw error;
        }
      }),
    stage: change => run(async () => ({ kind: 'staged', staged: await stageLoginChange(client, change) }) as const),
    applyStaged,
    discard: async staged => discardLoginChange(client, staged.id),
    clear: () => setRefusal(null),
    refuse: sentence => setRefusal(sentence),
    daemon: daemonOfClient(client),
    readLogin: async id => {
      try {
        return (await readLogins(client)).logins.find(login => login.id === id);
      } catch {
        return undefined;
      }
    },
  };
}
