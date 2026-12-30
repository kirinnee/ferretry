/**
 * The Sign-ins tab (docs/design/account-model.md §4.2): the logins kept on this machine, grouped by harness, each
 * with its status, its usage and who uses it — and each login's own page, where it is checked, signed in and (for an
 * environment login) tested.
 *
 * One page is one login. This screen reads and acts through Logins' own routes only (`GET /v1/logins`, check, test,
 * sign-in, local models, and the login change routes: add, label, switch off or on, sign out, remove). Every act that
 * changes the machine ends in a `ChangeApplyPanel`, so a caller that may not change it is told why before it clicks.
 */

import { Loading, WaitsForYourOk } from '@ferretry/app/ui';
import { daemonOfClient, PanelSlot, useSlotHasUsablePanels } from '@ferretry/app';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useContext } from 'react';
import {
  keyRefused,
  LOGIN_METER_SLOT,
  type LoginView,
  MACHINE_LEFT_SLOT,
  planWarnings,
  WORKS_WITH_SLOT,
} from '../../contract/index.ts';
import { renewalWords } from '../../contract/renewal-words.ts';
import { AccountStatus, ProviderQuota } from '../components/account-status.tsx';
import { harnessName } from '../../contract/harness-words.ts';
import { type LoginsClient, refusalSentence } from '../lib/client.ts';
import { OLLAMA_PRESET_ID } from '../lib/local-models.ts';
import { checkLogin, readLogins } from '../lib/logins-api.ts';
import {
  hasSharedEmails,
  loginExplanation,
  loginGroups,
  loginHarnesses,
  loginScreenTitles,
  loginUse,
  plural,
  refusedKey,
  shownStatus,
  signedInSentence,
  slotBadge,
  type UsageBar,
  usageBars,
  usageBarText,
  usageReadAgo,
} from '../lib/logins-view.ts';
import { Badge, Button, ChangeApplyPanel, cn, InlineCode } from '../ui.ts';
import { useSignInsLogin } from '../lib/sign-ins-route.ts';
import { useLoginReads } from '../lib/use-login-reads.ts';
import { AddLoginPanel } from './add-login-panel.tsx';
import { useToolAccounts } from '../lib/tool-accounts.ts';
import { ToolAccounts } from './tool-accounts.tsx';
import {
  authorityRefusal,
  CardSwitch,
  AutoMoveControl,
  DisableControl,
  AddressEditor,
  LabelEditor,
  RemoveZone,
  SignOutZone,
} from './login-changes-panels.tsx';
import { LoginAnswers, type LoginChanges, useLoginChanges } from '../lib/login-changes.ts';
import { LocalModelsPanel } from './local-models-panel.tsx';
import { environmentChip, LoginEnvironmentSection } from './login-environment.tsx';
import { MissingKeyForms } from './missing-key-form.tsx';
import { LoginSignIn } from './login-sign-in.tsx';
import { OldKeyFerrets } from './old-key-ferrets.tsx';
import { UsedByLine } from './used-by-line.tsx';
import { useLocalModels } from './use-local-models.ts';

/** The columns every meter on a login shares, so the bars start and end in the same place. */
const METER_LABEL = 'w-12 shrink-0 whitespace-nowrap text-muted';
// On a narrow panel the words sit beside the label and the bar takes the full width below them; from a 480px panel (container query in logins.css, never the window) all three share a row.
const METER_ROW = 'fy-lg-meter flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta';
const METER_BAR = 'fy-lg-meter__bar order-last basis-full';
// `basis-0` keeps the words on the label's line on a phone (they wrap inside their share) rather than dropping to a line of their own.
const METER_WORDS = 'fy-lg-meter__words min-w-0 flex-1 basis-0 text-right text-muted';

function UsageBars({ login, now }: { readonly login: LoginView; readonly now: number }) {
  const bars = usageBars(login, now);
  const readAgo = usageReadAgo(login.usage.at, now);
  if (bars === null)
    return (
      <p className="m-0 text-meta text-muted" data-login-usage="unknown">
        {login.store === 'host'
          ? 'No number yet. Check now reads it with your terminal’s sign-in. If none comes, there is no sign-in file in its usual place (a Mac keeps it in the keychain), the sign-in ran out, or the company did not answer.'
          : 'Usage not measured yet'}
      </p>
    );
  return (
    <div className="flex flex-col gap-1" data-login-usage="">
      {bars.map((usage: UsageBar) => (
        <div key={usage.label} className={METER_ROW}>
          <span className={METER_LABEL}>{usage.label}</span>
          <span
            role="img"
            aria-label={usageBarText(usage)}
            className={cn('relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-2', METER_BAR)}
          >
            <span
              className={cn('absolute inset-y-0 left-0 rounded-full', usage.high ? 'bg-warn' : 'bg-accent')}
              style={{ width: `${String(usage.percent ?? 0)}%` }}
            />
          </span>
          <span className={METER_WORDS}>
            {usage.percent === null ? 'not measured' : `${String(usage.percent)}% used`}
            {usage.resets === null ? '' : ` · ${usage.resets}`}
          </span>
        </div>
      ))}
      {readAgo === null ? null : (
        <p className="m-0 text-meta text-muted" data-login-usage-age="">
          {readAgo}
        </p>
      )}
    </div>
  );
}

/**
 * Where a login stands against its spend budget (v4's "$/day" and "$/week" bars): the panel Usage contributes to
 * `logins.login-meter`, handed the budget the list carries. Nothing is drawn for a login with no budget, or where no
 * panel is placed or usable on this machine.
 */
function BudgetMeter({
  login,
  daemon,
  machineName,
}: {
  readonly login: LoginView;
  readonly daemon: string | undefined;
  readonly machineName: string;
}) {
  const usable = useSlotHasUsablePanels(daemon ?? '', LOGIN_METER_SLOT);
  if (login.budget === undefined || daemon === undefined || !usable) return null;
  return (
    <PanelSlot
      daemon={daemon}
      slot={LOGIN_METER_SLOT}
      subject={login.id}
      props={{ budget: login.budget, machineName }}
    />
  );
}

/** What a login's quota shows: its provider's reading, or its two windows once it is ready, then its spend budget. */
function Quota({
  login,
  now,
  daemon,
  machineName,
}: {
  readonly login: LoginView;
  readonly now: number;
  readonly daemon: string | undefined;
  readonly machineName: string;
}) {
  // A refused key is what the login's status says already; the same words again would be noise.
  const said = keyRefused(login) && login.usage.provider?.via === 'unknown';
  const quota = said ? null : login.usage.provider !== undefined ? (
    <ProviderQuota reading={login.usage.provider} now={now} />
  ) : login.status.word === 'ready' ? (
    <UsageBars login={login} now={now} />
  ) : null;
  return (
    <div className="flex min-w-0 max-w-xl flex-col gap-2">
      {quota}
      <BudgetMeter login={login} daemon={daemon} machineName={machineName} />
    </div>
  );
}

/** The refresher's status under a login's status: when it renews next and what the last attempt did (a due Claude login says it needs you). */
function RenewalLine({ login, now }: { readonly login: LoginView; readonly now: number }) {
  const words = renewalWords(login.renewal, now);
  if (words === undefined) return null;
  const needsYou = login.renewal?.last?.result === 'needs_you' || login.renewal?.last?.result === 'failed';
  return (
    <span
      className={cn('text-meta', needsYou ? 'text-warn' : 'text-muted')}
      data-login-renewal={login.renewal?.last?.result ?? 'next'}
    >
      {words}
    </span>
  );
}

/** The badges a login carries: an environment login's preset, its label, a copied slot. */
/** `card`: a list card sits under its tool's heading and its name already says what kind of login it is, so that chip is left out. */
function LoginBadges({ login, card = false }: { readonly login: LoginView; readonly card?: boolean }) {
  const slot = slotBadge(login);
  return (
    <span className="flex min-w-0 flex-wrap gap-1 empty:hidden" data-login-badges="">
      {login.environment === undefined || card ? null : (
        <Badge tone="accent" className="max-w-full !whitespace-normal" data-login-environment-chip="">
          {environmentChip(login.environment)}
        </Badge>
      )}
      {login.disabled === undefined ? null : (
        <Badge tone="warn" data-login-disabled-badge="">
          Disabled
        </Badge>
      )}
      {slot === null ? null : <Badge className="max-w-full !whitespace-normal">{slot}</Badge>}
    </span>
  );
}

/** What `fy` and its file call a login, under its name (the name is the email where the daemon sent one: `loginScreenTitles`). */
function LoginIds({ login }: { readonly login: LoginView }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5 text-meta text-muted">
      <span
        className="break-all font-mono"
        data-login-file=""
        title="The name of this login’s file, which fy commands use"
      >
        {login.id}
      </span>
    </span>
  );
}

interface LoginPageProps {
  readonly login: LoginView;
  /** What this page calls the login: Runtimes' words for it. */
  readonly name: string;
  readonly machineName: string;
  readonly client: LoginsClient;
  readonly reload: () => Promise<void>;
  readonly onBack: () => void;
  readonly now: number;
  readonly clock: () => number;
  readonly pollMs?: number;
}

function LoginPage({ login, name, machineName, client, reload, onBack, now, clock, pollMs }: LoginPageProps) {
  const daemon = daemonOfClient(client);
  const changes = useLoginChanges(client);
  const [notice, setNotice] = useState<string | null>(null);
  const [signedInFor, setSignedInFor] = useState<readonly string[] | null>(null);
  const [checking, setChecking] = useState(false);
  const status = shownStatus(login);
  const word = checking ? 'checking' : status.word;
  const needsSignIn = login.status.word === 'needs_sign_in';
  // An Ollama login lists what Ollama has installed: read once when its page opens, then on Check again.
  const ollama = login.environment?.preset?.id === OLLAMA_PRESET_ID;
  const local = useLocalModels({ client, enabled: ollama });
  // Where Runtimes fills the works-with slot, the account's page says who uses it and who it can be used with as rows; else the old lines stand.
  const usesDrawn = useSlotHasUsablePanels(daemon ?? '', WORKS_WITH_SLOT);
  // The line a maker's plan asks for an agent it does not list, for each agent this account is offered for (plan-rules.ts owns the rule).
  const lines = planWarnings(login, login.offeredFor ?? login.harnesses);

  const check = async (): Promise<void> => {
    setNotice(null);
    setChecking(true);
    try {
      const checked = await checkLogin(client, login.id);
      setNotice(
        checked.status.word === 'ready' ? 'Checked. The login works.' : `Checked. ${checked.status.explanation}`,
      );
    } catch (error) {
      setNotice(refusalSentence(error));
    } finally {
      setChecking(false);
      await reload();
    }
  };

  return (
    <section className="fy-lg-groups min-w-0" data-login-page={login.id}>
      <div className="fy-lg-group">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="kt-btn--flush-start self-start"
          data-page-back=""
          onClick={onBack}
        >
          <ChevronLeft size={16} aria-hidden="true" />
          Logins
        </Button>
        <h3 className="m-0 mt-2 font-display text-title font-semibold tracking-display text-fg">{name}</h3>
        <div className="mt-1" data-login-id="">
          <LoginIds login={login} />
        </div>
        <div className="mt-2">
          <LoginBadges login={login} />
        </div>
        {daemon === undefined || usesDrawn ? null : (
          <PanelSlot daemon={daemon} slot={WORKS_WITH_SLOT} props={{ harnesses: login.harnesses }} />
        )}
      </div>

      <div className="fy-lg-group" data-login-status={word}>
        <AccountStatus
          word={word}
          showLabel
          {...(checking ? {} : { label: status.label })}
          className="text-row font-semibold text-fg"
        />
        <p className="m-0 text-cell leading-base text-muted">
          {checking ? (
            <Loading kind="bar" label={`Checking with ${harnessName(login.harness)}…`} />
          ) : (
            loginExplanation(login)
          )}
        </p>
        <RenewalLine login={login} now={now} />
        {login.environment === undefined ? null : (
          <MissingKeyForms
            environment={login.environment}
            refused={refusedKey(login)}
            stillRefused={async name => {
              const now = (await readLogins(client)).logins.find(each => each.id === login.id);
              return now !== undefined && refusedKey(now) === name;
            }}
            client={client}
            machineName={machineName}
            authority={changes.authority}
            reload={reload}
          />
        )}
        {login.environment === undefined ? null : <OldKeyFerrets key={login.id} login={login} client={client} />}
        <Quota login={login} now={now} daemon={daemon} machineName={machineName} />
      </div>

      {login.environment === undefined ? null : (
        <LoginEnvironmentSection
          loginId={login.id}
          environment={login.environment}
          client={client}
          online
          machineName={machineName}
          changes={changes}
          reload={reload}
        />
      )}

      {ollama ? <LocalModelsPanel machineName={machineName} read={local} onCheck={local.check} /> : null}

      {notice === null ? null : (
        <p role="status" className="m-0 text-cell leading-base text-fg" data-login-notice="">
          {notice}
        </p>
      )}

      {signedInFor === null ? null : (
        <div className="flex flex-col gap-2" role="status" data-login-signed-in="">
          <p className="m-0 text-row font-semibold text-ok">{signedInSentence(signedInFor.length)}</p>
        </div>
      )}

      {needsSignIn ? (
        <LoginSignIn
          login={login}
          title={name}
          machineName={machineName}
          client={client}
          {...(pollMs === undefined ? {} : { pollMs })}
          onSignedIn={() => {
            setSignedInFor(login.usedBy);
            void reload();
          }}
        />
      ) : (
        <div className="flex flex-col gap-3" data-login-actions="">
          {login.checkNow.available ? (
            <ChangeApplyPanel
              machineName={machineName}
              authority={changes.authority}
              busy={checking}
              busyLabel="Checking…"
              refusal={null}
              submitLabel="Check now"
              variant="primary"
              onSubmit={() => void check()}
            />
          ) : (
            <p className="m-0 text-cell text-muted">{login.checkNow.reason}</p>
          )}
        </div>
      )}

      <div className="fy-lg-group">
        <LabelEditor login={login} machineName={machineName} changes={changes} reload={reload} />
        <AddressEditor login={login} machineName={machineName} changes={changes} reload={reload} />
        <DisableControl login={login} machineName={machineName} changes={changes} reload={reload} now={clock} />
        <AutoMoveControl login={login} changes={changes} reload={reload} />
      </div>

      {daemon !== undefined && usesDrawn ? (
        <div className="fy-lg-group" data-login-uses-slot="">
          <PanelSlot
            daemon={daemon}
            slot={WORKS_WITH_SLOT}
            props={{
              harnesses: login.harnesses,
              loginId: login.id,
              name,
              ...(login.offeredFor === undefined ? {} : { offeredFor: login.offeredFor }),
              // A maker's plan that does not list an agent is said, not stopped (the rule is plan-rules.ts, nowhere else).
              ...(Object.keys(lines).length === 0 ? {} : { planWarnings: lines }),
            }}
          />
        </div>
      ) : (
        <div className="fy-lg-group">
          <h4 className="m-0 text-meta font-semibold uppercase text-muted">Used by</h4>
          {/* A count, not the runtimes' stored names: those mean nothing to a person. The names stay one hover away. */}
          <p
            className="mb-0 mt-1 text-cell text-muted"
            data-login-used-by=""
            {...(login.usedBy.length === 0 ? {} : { title: login.usedBy.join(', ') })}
          >
            {login.usedBy.length === 0 ? (
              'No runtime uses this login yet.'
            ) : (
              <UsedByLine login={login} title={name} daemon={daemon} />
            )}
          </p>
          {login.usedBy.length === 0 && login.cliMissing === true ? (
            <p className="mb-0 mt-1 text-cell text-muted" data-login-no-cli="">
              Install{' '}
              {loginHarnesses(login)
                .map(harness => harnessName(harness))
                .join(' or ')}{' '}
              on {machineName} to use this login.
            </p>
          ) : null}
        </div>
      )}

      <div className="fy-lg-group">
        {needsSignIn ? null : <SignOutZone login={login} machineName={machineName} changes={changes} reload={reload} />}
        <RemoveZone
          login={login}
          machineName={machineName}
          changes={changes}
          onRemoved={() => {
            onBack();
            void reload();
          }}
        />
      </div>
    </section>
  );
}

/** The one act a card can have open: its sign-in, its switch-off form, or its removal's confirmation. */
type CardAct = 'sign-in' | 'disable' | 'remove';

/**
 * One login's card: the row that opens its page, with what is done on the card itself — the on/off switch beside the
 * name, and under it Remove and, for a login that needs one, its sign-in. Each opens under the card; the page keeps
 * the same acts for a login you are already looking at.
 */
function LoginRow({
  login,
  name,
  client,
  pollMs,
  daemon,
  now,
  clock,
  machineName,
  changes,
  reload,
  open,
  elsewhere,
  onAct,
  onSignedIn,
  onOpen,
}: {
  /** What the card calls this login: Runtimes' words for it. */
  readonly name: string;
  readonly client: LoginsClient;
  readonly pollMs?: number;
  /** The act open on THIS card, if any: its sign-in, the switch-off form or the removal's confirmation. */
  readonly open: CardAct | null;
  /** Another card has an act open: this card's controls wait for it (one at a time, so a refusal is never shared). */
  readonly elsewhere: boolean;
  readonly onAct: (act: CardAct | null) => void;
  /** Its sign-in on the card worked: the list says so, since the card itself moves to its tool's group. */
  readonly onSignedIn: () => void;
  readonly login: LoginView;
  readonly now: number;
  readonly clock: () => number;
  readonly machineName: string;
  readonly changes: LoginChanges;
  readonly reload: () => Promise<void>;
  readonly onOpen: () => void;
  /** The machine this card is on, which a contributed panel is addressed through. */
  readonly daemon: string | undefined;
}) {
  const [refused, setRefused] = useState<string | null>(null);
  const refusal = authorityRefusal(changes);
  const status = shownStatus(login);
  const isRefused = keyRefused(login);
  const signedOut = login.status.word === 'needs_sign_in';
  const canSignIn = signedOut && login.signIn.available;
  return (
    <div className="kt-panel flex min-w-0 flex-col gap-3 p-panel" data-login-card-wrap={login.id}>
      <div className="relative flex min-w-0 items-start gap-3">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-3 bg-transparent p-0 text-left"
          data-login-card={login.id}
          data-login-row={login.id}
          onClick={onOpen}
        >
          <AccountStatus {...status} className="mt-1" />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="block min-h-9 break-words pr-40 text-row font-semibold text-fg" data-login-name="">
              {name}
            </span>
            <LoginIds login={login} />
            <LoginBadges login={login} card />
            <span className="text-cell text-muted">
              {status.label} · {loginUse(login, name)}
            </span>
            {signedOut && !login.signIn.available ? (
              <span className="text-meta text-warn" data-login-card-why="">
                {loginExplanation(login)}
              </span>
            ) : null}
            <RenewalLine login={login} now={now} />
            <Quota login={login} now={now} daemon={daemon} machineName={machineName} />
          </span>
        </button>
        <span className="absolute right-0 top-0 z-10 flex items-center gap-2" data-login-card-controls="">
          <CardSwitch
            login={login}
            name={name}
            changes={changes}
            reload={reload}
            blocked={elsewhere || open === 'remove' || open === 'sign-in'}
            asking={open === 'disable'}
            onAsk={asking => onAct(asking ? 'disable' : null)}
            onRefused={setRefused}
          />
          <button
            type="button"
            className="inline-flex min-h-[44px] min-w-[28px] shrink-0 items-center justify-center gap-1 border-0 bg-transparent p-0 text-meta text-muted"
            aria-label={`Open ${name}`}
            onClick={onOpen}
          >
            Open
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </span>
      </div>
      {refused === null ? null : (
        <p role="alert" className="m-0 text-cell leading-base text-err" data-login-switch-refused="">
          {refused}
        </p>
      )}
      {open === 'disable' && login.disabled === undefined ? (
        <DisableControl
          login={login}
          machineName={machineName}
          changes={changes}
          reload={reload}
          now={clock}
          onDone={() => onAct(null)}
        />
      ) : null}
      {open === 'sign-in' ? (
        <LoginSignIn
          login={login}
          title={name}
          machineName={machineName}
          client={client}
          {...(pollMs === undefined ? {} : { pollMs })}
          autoStart
          onClose={() => onAct(null)}
          onSignedIn={() => {
            onAct(null);
            onSignedIn();
            void reload();
          }}
        />
      ) : open === 'remove' ? (
        <RemoveZone
          login={login}
          machineName={machineName}
          changes={changes}
          askAtOnce
          onKeep={() => onAct(null)}
          onRemoved={() => {
            onAct(null);
            void reload();
          }}
        />
      ) : (
        <div className="mt-auto flex flex-wrap items-center justify-end gap-2" data-login-card-footer="">
          {refusal === null ? null : (
            <span className="min-w-0 flex-1 text-meta leading-base text-muted" data-login-card-locked="">
              {canSignIn ? 'Sign in and Remove are off here' : 'Remove is off here'}: <InlineCode text={refusal} />
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-err"
            data-login-card-remove={login.id}
            aria-label={`Remove ${name}`}
            title={refusal ?? undefined}
            disabled={changes.busy || elsewhere || open === 'disable' || refusal !== null}
            onClick={() => {
              changes.clear();
              setRefused(null);
              onAct('remove');
            }}
          >
            Remove
          </Button>
          {canSignIn ? (
            <Button
              type="button"
              variant="primary"
              data-login-card-sign-in={login.id}
              aria-label={`Sign in to ${name}`}
              title={refusal ?? undefined}
              disabled={changes.busy || elsewhere || open === 'disable' || refusal !== null}
              onClick={() => {
                setRefused(null);
                onAct('sign-in');
              }}
            >
              Sign in
            </Button>
          ) : null}
          {isRefused || (login.environment?.missingSecrets.length ?? 0) > 0 ? (
            <Button
              type="button"
              variant="primary"
              data-login-card-add-key={login.id}
              aria-label={`${isRefused ? 'Change' : 'Add'} the key of ${name}`}
              onClick={onOpen}
            >
              {isRefused ? 'Change key' : 'Add key'}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** The tools whose own plugin says it draws something in Logins' machine-left slot, by key. */
function useShownTools(): readonly [ReadonlySet<string>, (tool: string, shown: boolean) => void] {
  const [tools, setTools] = useState<ReadonlySet<string>>(new Set());
  const tell = useCallback((tool: string, shown: boolean): void => {
    setTools(held => {
      if (held.has(tool) === shown) return held;
      const next = new Set(held);
      if (shown) next.add(tool);
      else next.delete(tool);
      return next;
    });
  }, []);
  return [tools, tell];
}

/** The group of the sign-ins the machine itself holds: drawn by their own plugins, and not there at all until one has something to say. */
function MachineLeft({
  daemon,
  shown,
  onShown,
}: {
  readonly daemon: string | undefined;
  readonly shown: boolean;
  readonly onShown: (tool: string, shown: boolean) => void;
}) {
  const usable = useSlotHasUsablePanels(daemon ?? '', MACHINE_LEFT_SLOT);
  if (daemon === undefined || !usable) return null;
  return (
    <div className={shown ? 'fy-lg-group' : 'hidden'} data-logins-group="machine">
      <h4 className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">Whole machine</h4>
      <ul className="fy-lg-cards">
        <li className="min-w-0">
          <PanelSlot daemon={daemon} slot={MACHINE_LEFT_SLOT} props={{ look: 'list', onShown }} />
        </li>
      </ul>
    </div>
  );
}

export interface SignInsTabProps {
  readonly client: LoginsClient;
  /** Supplied in tests. */
  readonly now?: () => number;
  readonly pollMs?: number;
  /** The browser whose address names the page to open. Supplied in tests. */
  readonly browser?: Window;
}

/** The tab, in the container its columns are measured against (the Settings panel's width, never the window's). */
export function SignInsTab(props: SignInsTabProps) {
  const [answers, setAnswers] = useState(0);
  return (
    <div className="fy-lg">
      <WaitsForYourOk
        daemon={daemonOfClient(props.client)}
        file="logins/"
        onAnswered={() => setAnswers(count => count + 1)}
      />
      <LoginAnswers.Provider value={answers}>
        <SignInsBody {...props} />
      </LoginAnswers.Provider>
    </div>
  );
}

function SignInsBody({ client, now = () => globalThis.Date.now(), pollMs, browser }: SignInsTabProps) {
  // The logins whose page, or a box of whose card, is open now: a background read never takes one of them away.
  const holding = useRef<ReadonlySet<string>>(new Set());
  const [state, reload, settle] = useLoginReads(client, holding);
  // What waited was answered in the Requests window: the logins are read again.
  const answers = useContext(LoginAnswers);
  useEffect(() => {
    if (answers > 0) void reload();
  }, [answers, reload]);
  const [adding, setAdding] = useState(false);
  // The page the address names, and the way the tab opens one: a link from another tab (Runtimes'
  // "Add a new login in Sign-ins", a runtime's login that needs sign-in) lands on the login's page.
  const [detail, openDetail] = useSignInsLogin(state.kind === 'ready' ? state.list.machine : null, browser);
  // Opening or leaving a login's page is the moment to show what was held back: nobody has begun anything on it yet.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `detail` is the moment, not a value the effect reads
  useEffect(() => settle(), [detail, settle]);
  // The own accounts of the tools that sign in by themselves stand on the same page, and a link may name one of them.
  const accounts = useToolAccounts(client);
  const daemon = daemonOfClient(client);
  const [toolAccounts] = accounts;
  const own = toolAccounts.kind === 'ready' ? toolAccounts.list.toolLogins.length : 0;
  const missing =
    toolAccounts.kind !== 'loading' &&
    !(toolAccounts.kind === 'ready' && toolAccounts.list.toolLogins.some(account => account.id === detail));
  // One change state for every card on the list: only one act is under way at a time.
  const cardChanges = useLoginChanges(client);
  // The ONE card act open on the list, by login: opening another card's act waits for this one to finish or be cancelled.
  const [cardAct, setCardAct] = useState<{ readonly id: string; readonly act: CardAct } | null>(null);
  holding.current = new Set([detail, cardAct?.id].filter((id): id is string => id !== null && id !== undefined));

  /** The login last signed in from its card, said above the groups until another card's act starts. */
  const [signedIn, setSignedIn] = useState<string | null>(null);
  // The sign-ins the machine itself holds whose own plugin draws a card here (Google Antigravity): counted like any other.
  const [ofMachine, tellShown] = useShownTools();

  if (state.kind === 'loading') return <Loading kind="page" label="Reading the logins on this machine…" />;
  if (state.kind === 'failed')
    return (
      <p role="alert" className="m-0 text-cell leading-base text-warn" data-logins-failed="">
        {state.sentence}
      </p>
    );

  const { list } = state;
  const titles = loginScreenTitles(list);
  const login = detail === null ? undefined : list.logins.find(item => item.id === detail);
  if (login !== undefined)
    return (
      <LoginPage
        key={login.id}
        login={login}
        name={titles.get(login.id) ?? login.id}
        machineName={list.machine}
        client={client}
        reload={reload}
        onBack={() => openDetail(null)}
        now={now()}
        clock={now}
        {...(pollMs === undefined ? {} : { pollMs })}
      />
    );

  if (adding)
    return (
      <section className="fy-lg-group" data-logins-adding="">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="kt-btn--flush-start self-start"
          onClick={() => setAdding(false)}
        >
          <ChevronLeft size={16} aria-hidden="true" />
          Logins
        </Button>
        <AddLoginPanel
          client={client}
          onAdded={id => {
            setAdding(false);
            openDetail(id);
            void reload();
          }}
        />
      </section>
    );

  return (
    <section className="fy-lg-groups min-w-0" data-logins-tab="">
      {detail === null || !missing ? null : (
        <p role="status" className="m-0 text-cell text-warn" data-login-missing="">
          That login is not on {list.machine} any more.
        </p>
      )}
      {list.logins.length + ofMachine.size + own === 0 ? (
        <div className="flex max-w-xl flex-col items-start gap-2 py-4" data-logins-empty="">
          <h3 className="m-0 text-row font-semibold text-fg">No logins on {list.machine}</h3>
          <p className="m-0 text-cell leading-base text-muted">
            A login is one sign-in or key to Claude Code or Codex. It belongs to this machine.
          </p>
          <Button type="button" variant="primary" data-add-login="" onClick={() => setAdding(true)}>
            Add a login
          </Button>
        </div>
      ) : (
        <>
          <div className="fy-lg-group" data-logins-heading="">
            <div className="flex min-w-0 flex-col gap-1">
              <p className="m-0 text-cell leading-base text-muted">
                Each login is one sign-in or key to Claude Code or Codex, and belongs to this machine.
              </p>
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
              <p className="m-0 text-cell text-muted">
                {plural(list.logins.length + ofMachine.size + own, 'login')} on {list.machine}
              </p>
              <Button type="button" variant="primary" data-add-login="" onClick={() => setAdding(true)}>
                Add a login
              </Button>
            </div>
          </div>
          {signedIn === null ? null : (
            <p role="status" className="m-0 text-row font-semibold text-ok" data-login-signed-in="">
              {signedIn}
            </p>
          )}
          {loginGroups(list).map(group => (
            <div key={group.scope} className="fy-lg-group" data-logins-group={group.scope}>
              <h4 className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">{group.title}</h4>
              <ul className="fy-lg-cards">
                {group.logins.map(item => (
                  <li key={item.id} className="min-w-0">
                    <LoginRow
                      login={item}
                      name={titles.get(item.id) ?? item.id}
                      client={client}
                      {...(pollMs === undefined ? {} : { pollMs })}
                      daemon={daemonOfClient(client)}
                      now={now()}
                      clock={now}
                      machineName={list.machine}
                      changes={cardChanges}
                      reload={reload}
                      open={cardAct?.id === item.id ? cardAct.act : null}
                      elsewhere={cardAct !== null && cardAct.id !== item.id}
                      onAct={act => {
                        cardChanges.clear();
                        if (act !== null) setSignedIn(null);
                        // Only its own act: an answer that comes late never closes what another card opened meanwhile.
                        setCardAct(held => (act !== null ? { id: item.id, act } : held?.id === item.id ? null : held));
                      }}
                      onSignedIn={() =>
                        setSignedIn(`${titles.get(item.id) ?? item.id}: ${signedInSentence(item.usedBy.length)}`)
                      }
                      onOpen={() => {
                        setCardAct(null);
                        openDetail(item.id);
                      }}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {hasSharedEmails(list) ? (
            <p className="m-0 text-cell leading-base text-muted" data-logins-labels-hint="">
              Two logins share an email, so each has a label you chose.
            </p>
          ) : null}
        </>
      )}
      {daemon === undefined ? null : (
        <ToolAccounts
          client={client}
          daemon={daemon}
          read={accounts}
          {...(detail === null ? {} : { wanted: detail })}
        />
      )}
      <MachineLeft daemon={daemonOfClient(client)} shown={ofMachine.size > 0} onShown={tellShown} />
    </section>
  );
}
