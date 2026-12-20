/**
 * Settings › Secure copy › Standing sign-in rules: every rule on this machine with its status (an owner-side word: a
 * suspension is never put in a ferret's session), the rules a machine staged with `fy rules add` waiting for this
 * device's passkey, and one tap to narrow or revoke. Narrowing and revoking need no passkey, because they only take
 * away; resuming or approving again opens the sheet. Names come from the secrets-gated rule route; a device that may not
 * use secrets sees one sentence and the page stops asking.
 */

import type { SignInRuleList, SignInRuleStaged, SignInRuleView } from '../../../contract/routes/index.ts';
import { daemonOfClient } from '@ferretry/app';
import { ConfirmToSee, Loading } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isStepUpRefusal, type ReadMode } from '../../lib/step-up-refusal.ts';
import {
  dropRuleStage,
  failureWords,
  isForbidden,
  listRules,
  narrowRule,
  RULE_DAMAGED_WORDS,
  RULE_HONEST_LIMIT,
  RULE_NO_ACCOUNTS_DEVICE_WORDS,
  type RuleAsk,
  type RuleClient,
  type RuleProgress,
  revokeRule,
  runMachineRuleConfirm,
  stagedFlags,
  timeWords,
} from '../../lib/sign-in-rules.ts';
import { RULE_LINKED_STAGE_GONE_WORDS, type RuleLinkHold } from '../../lib/rule-link.ts';
import { SignInRuleCard } from '../accounts/sign-in-rule-card.tsx';
import { SignInRuleSheetHost } from '../accounts/sign-in-rule-panel.tsx';
import { RuleStillAsked } from '../accounts/sign-in-rule-sheet.tsx';
import { SignInRuleWords } from '../accounts/sign-in-rule-words.tsx';

const POLL_MS = 5_000;

type Ask = RuleAsk | undefined;

export interface SignInRulesSurfaceProps {
  /** The Accounts client of the machine this tab is on (the app shell builds this half once per machine). */
  readonly client: RuleClient;
  /** Asks for the passkey bound to the stage; absent where this device cannot ask. */
  readonly askPasskey?: Ask;
  /** How often the list is read again (the harness and tests). */
  readonly pollMs?: number;
  /** Where a `#rules/<stage>` link this half's device view sent here waits for the list (absent: no link reaches it). */
  readonly ruleLink?: RuleLinkHold;
}

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'failed'; readonly words: string }
  /** The read was refused for want of the passkey step-up (a cancelled prompt): offer to ask again. */
  | { readonly kind: 'step-up' }
  | { readonly kind: 'ready'; readonly list: SignInRuleList };

const PROGRESS_WORDS: Readonly<Record<RuleProgress, string>> = {
  staging: 'Taking it…',
  passkey: 'Waiting for your passkey…',
  committing: 'Approving…',
};

/** A rule a machine staged, waiting for this device's passkey. Every warning is drawn from the stage's structured flags. */
export function MachineRuleStage({
  staged,
  phase,
  canUsePasskey,
  highlighted = false,
  onConfirm,
  onDeny,
}: {
  readonly staged: SignInRuleList['stages'][number];
  readonly phase:
    | { readonly kind: 'idle' }
    | { readonly kind: 'working'; readonly progress: RuleProgress }
    | { readonly kind: 'dismissed' }
    | { readonly kind: 'failed'; readonly words: string };
  readonly canUsePasskey: boolean;
  /** A `#rules/<stage>` link opened this row: it is ringed and scrolled to. */
  readonly highlighted?: boolean;
  readonly onConfirm: () => void;
  readonly onDeny: () => void;
}) {
  const working = phase.kind === 'working';
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [highlighted]);
  return (
    <article
      className={`flex min-w-0 flex-col gap-2 border-t border-border py-3 ${highlighted ? 'ring-2 ring-accent' : ''}`}
      data-rule-stage={staged.stage}
      ref={ref}
      {...(highlighted ? { 'data-highlighted': '' } : {})}
    >
      <p className="m-0 text-ui font-medium text-fg" data-rule-machine="">
        A machine asked for this rule
        {staged.machine === undefined ? '' : ` at ${timeWords(staged.machine.askedAt)}`}
      </p>
      <SignInRuleWords does={staged.does} flags={stagedFlags(staged)} rows={staged.rows} />
      <p className="m-0 text-meta text-muted">
        Waits until <span className="mono">{timeWords(staged.stageExpiresAt)}</span>. The rule ends{' '}
        <span className="mono">{timeWords(staged.expiresAt)}</span>.
      </p>
      {phase.kind === 'working' ? (
        <p className="m-0 text-ui text-muted" data-rule-progress={phase.progress} role="status">
          {PROGRESS_WORDS[phase.progress]}
        </p>
      ) : null}
      {phase.kind === 'dismissed' ? (
        <p className="m-0 text-ui text-warn" data-rule-dismissed="" role="status">
          The passkey was dismissed, so nothing was approved.
        </p>
      ) : null}
      {phase.kind === 'failed' ? (
        <p className="m-0 text-ui text-err" data-rule-failure="" role="alert">
          {phase.words}
        </p>
      ) : null}
      {canUsePasskey ? null : (
        <p className="m-0 text-meta text-warn" data-rule-no-passkey="">
          This device cannot confirm with a passkey. Deny, or open this on a device that can.
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2" data-rule-actions="">
        <button
          className="kt-btn min-h-[44px]"
          data-rule-machine-deny=""
          disabled={working}
          onClick={onDeny}
          type="button"
        >
          Deny
        </button>
        <button
          className="kt-btn min-h-[44px]"
          data-rule-machine-confirm=""
          data-variant="primary"
          disabled={working || !canUsePasskey}
          onClick={onConfirm}
          type="button"
        >
          {working ? 'Approving…' : 'Confirm with passkey'}
        </button>
      </div>
    </article>
  );
}

/** A poll is the page's own read, never the owner acting. */
const QUIET: ReadMode = { quiet: true };

type StagePhase = Parameters<typeof MachineRuleStage>[0]['phase'];

/** Where no link ever arrives: a surface drawn without its device view. */
const NO_LINK_ARRIVES = (): (() => void) => () => {};

export function SignInRulesSurface({ client, askPasskey: ask, pollMs = POLL_MS, ruleLink }: SignInRulesSurfaceProps) {
  const [read, setRead] = useState<Read>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const [stagePhases, setStagePhases] = useState<Readonly<Record<string, StagePhase>>>({});
  const [again, setAgain] = useState<
    { readonly rule: SignInRuleView; readonly origin: 'resume' | 'renew' | 'widen' } | undefined
  >(undefined);
  const [reads, setReads] = useState(0);
  const forbidden = useRef(false);
  /** Set ONLY by the owner's press on "Confirm it's you": the next read is theirs and may ask for the passkey. */
  const pressed = useRef(false);
  const daemon = daemonOfClient(client as never);
  const link = useSyncExternalStore(ruleLink?.subscribe ?? NO_LINK_ARRIVES, () => ruleLink?.stageFor(daemon));
  const [linked, setLinked] = useState<{ readonly stage: string; readonly listed: boolean } | undefined>(undefined);

  // A `#rules/<stage>` link only picks a row to show. It is settled once the daemon's list has been read: listed, the row
  // is highlighted; not listed, the owner is told so. Nothing here binds or asks for a passkey.
  useEffect(() => {
    if (link === undefined) return;
    if (read.kind !== 'ready' && read.kind !== 'forbidden') return;
    setLinked(
      read.kind === 'ready' ? { stage: link, listed: read.list.stages.some(each => each.stage === link) } : undefined,
    );
    ruleLink?.settle(daemon);
  }, [link, read, ruleLink, daemon]);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    forbidden.current = false;
    // Only the press makes the first read explicit. A mount reads as it always did, and a reload after a write is the
    // page's own work; every poll after it is quiet, so a lapsed step-up window never raises a passkey prompt unasked.
    const first: ReadMode = pressed.current ? { quiet: false } : reads === 0 ? {} : { quiet: true };
    pressed.current = false;
    const readOnce = async (next: RuleClient, mode: ReadMode): Promise<void> => {
      try {
        const list = await listRules(next, mode);
        if (!current) return;
        setRead({ kind: 'ready', list });
        timer = setTimeout(() => void readOnce(next, QUIET), pollMs);
      } catch (cause) {
        if (!current) return;
        // The step-up refusal is a 403 too, so it is told apart FIRST: it waits for the owner's press, not for a new device.
        if (isStepUpRefusal(cause)) {
          // Waiting for the owner's press: nothing to poll until they confirm.
          setRead({ kind: 'step-up' });
        } else if (isForbidden(cause)) {
          // A device that may not use secrets is refused every time: say so once and stop asking.
          forbidden.current = true;
          setRead({ kind: 'forbidden' });
        } else {
          setRead({ kind: 'failed', words: failureWords(cause) });
          timer = setTimeout(() => void readOnce(next, QUIET), pollMs * 3);
        }
      }
    };
    void readOnce(client, first);
    return () => {
      current = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, pollMs, reads]);

  const reload = useCallback(() => setReads(count => count + 1), []);
  const press = useCallback(() => {
    pressed.current = true;
    reload();
  }, [reload]);

  const act = useCallback(
    async (key: string, action: (next: RuleClient) => Promise<unknown>): Promise<void> => {
      setBusy(true);
      setFailures(held => ({ ...held, [key]: '' }));
      try {
        await action(client);
        reload();
      } catch (cause) {
        setFailures(held => ({ ...held, [key]: failureWords(cause) }));
      } finally {
        setBusy(false);
      }
    },
    [client, reload],
  );

  const confirmStage = (staged: SignInRuleStaged | SignInRuleList['stages'][number]): void => {
    void runMachineRuleConfirm(
      {
        client,
        askPasskey: ask,
        report: progress => setStagePhases(held => ({ ...held, [staged.stage]: { kind: 'working', progress } })),
      },
      staged.stage,
    ).then(outcome => {
      const phase: StagePhase =
        outcome.kind === 'settled'
          ? { kind: 'idle' }
          : outcome.kind === 'dismissed'
            ? { kind: 'dismissed' }
            : { kind: 'failed', words: outcome.words };
      setStagePhases(held => ({ ...held, [staged.stage]: phase }));
      reload();
    });
  };

  if (read.kind === 'loading') return <Loading kind="page" label="Reading this daemon’s standing sign-in rules…" />;

  // Only sudo, su and doas rules are made and changed here: a website account's one rule is its switch, set on the account (W1-12b).
  const handRules = read.kind === 'ready' ? read.list.rules.filter(rule => rule.place.kind === 'terminal') : [];

  return (
    <section className="kt-panel p-panel" aria-label="Standing sign-in rules" data-sign-in-rules="">
      <h3 className="m-0 text-row font-semibold text-fg">Standing sign-in rules</h3>
      <p className="mb-0 mt-1 text-cell leading-base text-muted">
        Sudo, su and doas sign-ins you approved once, for any ferret, with a passkey (a website account uses its Use
        automatically switch). They end on time, on their cap, or the moment you revoke them.
      </p>
      <p className="mb-0 mt-1 text-cell leading-base text-muted" data-sign-in-rules-limit="">
        {RULE_HONEST_LIMIT}
      </p>
      {read.kind === 'forbidden' ? (
        <p className="mb-0 mt-3 text-ui text-warn" data-sign-in-rules-forbidden="" role="status">
          {RULE_NO_ACCOUNTS_DEVICE_WORDS}
        </p>
      ) : null}
      {read.kind === 'step-up' ? (
        <div className="mt-3">
          <ConfirmToSee
            line="This machine wants your passkey before it shows its standing sign-in rules."
            onConfirm={press}
          />
        </div>
      ) : null}
      {read.kind === 'failed' ? (
        <p className="mb-0 mt-3 text-ui text-err" data-sign-in-rules-error="" role="alert">
          This browser could not read this daemon’s standing rules: {read.words}
        </p>
      ) : null}
      {read.kind === 'ready' ? (
        <div className="mt-3 flex min-w-0 flex-col gap-3">
          {read.list.health === 'damaged' ? (
            <p className="m-0 text-ui text-err" data-rule-damaged="" role="alert">
              {RULE_DAMAGED_WORDS}
            </p>
          ) : null}
          {again === undefined ? null : (
            <SignInRuleSheetHost
              accountName={again.rule.account.label}
              autoRecipe={again.rule.flags.includes('auto-recipe')}
              before={again.rule}
              codeAvailable={again.rule.totp}
              onCancel={() => setAgain(undefined)}
              onSettled={() => {
                setAgain(undefined);
                reload();
              }}
              origin={again.origin}
              place={again.rule.place}
              replaces={again.rule.id}
              rules={{ client, askPasskey: ask }}
              signIn={again.rule.signIn}
              {...(again.rule.username === undefined ? {} : { username: again.rule.username })}
            />
          )}
          {linked !== undefined && !linked.listed ? (
            <p className="m-0 text-ui text-warn" data-rule-linked-gone="" role="status">
              {RULE_LINKED_STAGE_GONE_WORDS}
            </p>
          ) : null}
          {read.list.stages.map(staged => (
            <MachineRuleStage
              canUsePasskey={ask !== undefined}
              highlighted={linked?.listed === true && linked.stage === staged.stage}
              key={staged.stage}
              onConfirm={() => confirmStage(staged)}
              onDeny={() => {
                setStagePhases(held => ({ ...held, [staged.stage]: { kind: 'working', progress: 'staging' } }));
                void act(staged.stage, next => dropRuleStage(next, staged.stage)).then(() =>
                  setStagePhases(held => ({ ...held, [staged.stage]: { kind: 'idle' } })),
                );
              }}
              phase={stagePhases[staged.stage] ?? { kind: 'idle' }}
              staged={staged}
            />
          ))}
          {handRules.length === 0 && read.list.stages.length === 0 ? (
            <p className="m-0 text-ui text-faint" data-sign-in-rules-empty="">
              No standing rules. Every sign-in asks you.
            </p>
          ) : (
            handRules.map(rule => (
              <SignInRuleCard
                busy={busy}
                canUsePasskey={ask !== undefined}
                failure={failures[rule.id] === '' ? undefined : failures[rule.id]}
                key={rule.id}
                onNarrow={narrow => void act(rule.id, next => narrowRule(next, rule.id, narrow))}
                onReapprove={origin => setAgain({ rule, origin })}
                onRevoke={() => void act(rule.id, next => revokeRule(next, rule.id))}
                rule={rule}
              />
            ))
          )}
          <RuleStillAsked />
        </div>
      ) : null}
    </section>
  );
}
