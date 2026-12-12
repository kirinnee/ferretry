/**
 * A ferret's SUGGESTION of a standing sign-in rule (`rule-suggestion` on an ask), fetched and kept honest. The card is
 * drawn ONLY from that daemon-set ref: a ferret's plain ask with the same words draws plain. A suggestion is only a way
 * to open the owner's own sheet, with NOTHING ticked: it holds no stage, no proof and no fields. The names (the
 * account, the username) come from the secrets-gated accounts route, never from the ask's text; the ferret's reason is
 * shown faint and quoted, as the ferret's. The daemon closes the ask when the suggestion is answered or expires.
 */

import type {
  AccountSummary,
  SignInRuleScope,
  SignInRuleSuggestionView,
  SignInSummary,
} from '../../../contract/routes/index.ts';
import { ActionButton } from '@ferretry/app/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { readAccounts } from '../accounts/accounts-api.ts';
import {
  codeKeyLabel,
  dismissSuggestion,
  failureWords,
  isForbidden,
  listSuggestions,
  readFerretProject,
  RULE_NO_ACCOUNTS_DEVICE_WORDS,
  type RuleClient,
} from '../../lib/sign-in-rules.ts';
import { isStepUpRefusal } from '../../lib/step-up-refusal.ts';
import { SignInRuleSheetHost } from '../accounts/sign-in-rule-panel.tsx';
import { ConfirmToSee } from '../confirm-to-see.tsx';
import type { RulesBinding } from '../accounts/use-sign-in-rules.ts';

export interface SignInRuleSuggestionHostProps {
  /** The Accounts client of the machine the ask is on. */
  readonly client: RuleClient;
  readonly suggestionId: string;
  readonly agentName?: string;
  /** The ferret that asked: the owner may limit the rule to it. */
  readonly ferret?: string;
  /** Asks for the passkey bound to the stage; absent where this device cannot ask. */
  readonly askPasskey?: RulesBinding['askPasskey'];
  readonly onDone?: () => void;
}

interface Found {
  readonly suggestion: SignInRuleSuggestionView;
  readonly signIn: SignInSummary | undefined;
  readonly account: AccountSummary | undefined;
}

export function SignInRuleSuggestionHost({
  client,
  suggestionId,
  agentName,
  ferret: asking,
  askPasskey,
  onDone,
}: SignInRuleSuggestionHostProps) {
  // The ferret's board project, read from its record: the owner may limit the rule to it. Until it is read (or when the
  // ferret has none) the choice is simply not offered.
  const [project, setProject] = useState<string | undefined>(undefined);
  useEffect(() => {
    setProject(undefined);
    if (asking === undefined) return;
    let current = true;
    // The ferret read is quiet and swallows every failure: the card is drawn without a project choice.
    void readFerretProject(client, asking).then(found => {
      if (current) setProject(found);
    });
    return () => {
      current = false;
    };
  }, [client, asking]);
  const scopes = useMemo<readonly SignInRuleScope[]>(
    () => [
      { kind: 'any' },
      ...(asking === undefined ? [] : [{ kind: 'session' as const, session: asking }]),
      ...(project === undefined ? [] : [{ kind: 'project' as const, project }]),
    ],
    [asking, project],
  );
  const [found, setFound] = useState<Found | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  /** The daemon wants the owner's step-up to show this suggestion; the quiet read did not ask for it. */
  const [locked, setLocked] = useState(false);
  const [reads, setReads] = useState(0);
  /** Set by the owner's press on "Confirm it's you": the next read is theirs, so it may ask for the passkey. */
  const pressed = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` re-runs the read when the owner confirms
  useEffect(() => {
    let current = true;
    setForbidden(false);
    setLocked(false);
    const owned = pressed.current;
    pressed.current = false;
    const mode = { quiet: !owned };
    void listSuggestions(client, mode)
      .then(async ({ suggestions }) => {
        const suggestion = suggestions.find(each => each.id === suggestionId);
        // Not on the owner's list: answered (here or on another device) or expired: nothing to draw.
        if (suggestion === undefined) return undefined;
        const accounts = await readAccounts(client, mode);
        const signIn = accounts.signIns.find(each => each.id === suggestion.signIn);
        const account = signIn === undefined ? undefined : accounts.accounts.find(each => each.id === signIn.account);
        return { suggestion, signIn, account } satisfies Found;
      })
      .then(
        next => {
          if (current && next !== undefined) setFound(next);
        },
        cause => {
          // A device that can't see accounts is refused every time: say so once and stop asking.
          if (!current) return;
          // The page's own read is quiet: a step-up the daemon wants waits for the owner's press, not for opening the chat.
          if (isStepUpRefusal(cause)) {
            // The unlock ran out while the card was on screen: what it showed is dropped, not just hidden.
            setLocked(true);
            setFound(null);
            setSheet(false);
            setFailure(undefined);
          } else if (isForbidden(cause)) setForbidden(true);
          else setFailure(failureWords(cause));
        },
      );
    return () => {
      current = false;
    };
  }, [client, suggestionId, reads]);

  if (locked)
    return (
      <ConfirmToSee
        onConfirm={() => {
          pressed.current = true;
          setReads(count => count + 1);
        }}
      />
    );
  if (forbidden)
    return (
      <p className="m-0 text-ui text-warn" data-rule-suggestion-forbidden="" role="status">
        {RULE_NO_ACCOUNTS_DEVICE_WORDS}
      </p>
    );
  if (found === null)
    return failure === undefined ? null : (
      <p className="m-0 text-ui text-err" data-rule-failure="" role="alert">
        {failure}
      </p>
    );

  const { suggestion, signIn, account } = found;
  const ferret = agentName ?? 'The ferret';

  if (sheet && signIn !== undefined && account !== undefined)
    return (
      <SignInRuleSheetHost
        accountName={account.label}
        autoRecipe={signIn.autoApplyRecipe === true}
        codeAvailable={account.factors.some(key => key.automatic)}
        codeKey={codeKeyLabel(account.factors)}
        onCancel={() => setSheet(false)}
        onSettled={() => {
          setSheet(false);
          onDone?.();
        }}
        origin="suggestion"
        place={signIn.place}
        rules={{ client, askPasskey }}
        scopes={scopes}
        signIn={signIn.id}
        {...(account.username === undefined ? {} : { username: account.username })}
      />
    );

  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-rule-suggestion={suggestion.id}
      data-rule-suggestion-surface={suggestion.surface}
    >
      <p className="m-0 min-w-0 break-words text-ui text-fg" data-rule-suggestion-subject="">
        {signIn === undefined || account === undefined
          ? 'That sign-in is no longer saved.'
          : `${ferret} suggests a standing rule for ${account.label} on ${suggestion.host}.`}
      </p>
      <span className="text-meta text-faint" data-rule-suggestion-why="">
        {ferret} says: “{suggestion.why}”
      </span>
      <p className="m-0 text-cell text-muted">
        Nothing is ticked and nothing is approved. You choose what Ferretry may type, and for how long.
      </p>
      {failure === undefined ? null : (
        <p className="m-0 text-ui text-err" data-rule-failure="" role="alert">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2" data-rule-actions="">
        <ActionButton
          busyLabel="Dismissing…"
          className="min-h-[44px]"
          data-rule-suggestion-dismiss=""
          disabled={busy}
          onAction={async () => {
            setBusy(true);
            try {
              await dismissSuggestion(client, suggestion.id);
              onDone?.();
            } catch (cause) {
              // The failure line above says why; nothing is left to show beside the button.
              setBusy(false);
              setFailure(failureWords(cause));
            }
          }}
        >
          Dismiss
        </ActionButton>
        <button
          className="kt-btn min-h-[44px]"
          data-rule-suggestion-review=""
          data-variant="primary"
          disabled={busy || signIn === undefined || account === undefined}
          onClick={() => setSheet(true)}
          type="button"
        >
          Review the rule…
        </button>
      </div>
    </div>
  );
}
