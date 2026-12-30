/**
 * ACCOUNTS' REQUEST KIND: how this machine's approve-on-phone, recipe-suggestion and 2FA-key asks join the one Requests
 * modal that Asks owns. Accounts owns the cards and how each is drawn and answered (the same hosts the ask page uses);
 * Asks owns the queue, the seat, the tap and the dialog. The two meet only in the shell's request seam.
 *
 * - THE LIST is the machine's open asks that Accounts raised (the Agenda's one machine-wide read; each row's raise key
 *   names its card, and is read once). A change is an ask changing.
 * - EVERY CARD OPENS WITH ONE LINE saying which ferret wants which account, on which site and profile. Its words are facts
 *   the daemon told this app (an approval, an account list), never the ask's text. A fact that cannot be read now (the
 *   machine wants the owner's unlock) leaves its part out: the line still names the ferret, and the card inside says why.
 * - WITH AGENDA OFF there is no such list: phone approvals and device codes are read from Accounts' own routes (`without-agenda.tsx`).
 * - A PHONE APPROVAL and A DEVICE CODE say when they run out (within minutes); a recipe or a key can wait.
 *
 * The client is the shell's BACKGROUND client for this machine: it never raises a passkey prompt by itself. Task plans and
 * rule suggestions stay on the ask page; so does everything the Agenda answers alone.
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import {
  type BackgroundViewProps,
  DaemonCallError,
  type RequestCard,
  type RequestKind,
  usePasskeyAsk,
  useRegisterRequestKind,
} from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useMemo } from 'react';
import type { AccountList, DeviceCode } from '../../../contract/routes/index.ts';
import { bindPasskeys, type AccountsPasskeys } from '../../passkeys.ts';
import { accountTitle } from '../../lib/accounts-screen.ts';
import { recipeCardModel } from '../../lib/recipe-proposal-card.ts';
import { isStepUpRefusal } from '../../lib/step-up-refusal.ts';
import {
  accountsRows,
  deviceCodeTitle,
  FERRETS_ROUTE,
  ferretLabel,
  ferretNames,
  phoneFacts,
  raiseKeyOf,
  REQUEST_LIST_QUERY,
  REQUEST_LIST_ROUTE,
  REQUEST_ONE_ROUTE,
  REQUEST_TITLE,
  type RequestCardRef,
  type RequestFacts,
  type RequestRow,
  requestCardOf,
} from '../../lib/sign-in-request.ts';
import type { AccountsClient } from '../../shell.tsx';
import { listDeviceCodes, listPhoneApprovals, readAccounts, readSeedStage } from '../accounts/accounts-api.ts';
import { TwoFactorSeedHost } from '../two-factor/two-factor-seed-host.tsx';
import { ANSWERED_STAYS_MS } from './answer-taken.tsx';
import { CopySaveHost } from './copy-save-host.tsx';
import { DeviceCodeHost } from './device-code-host.tsx';
import { PhoneApprovalHost } from './phone-approval-host.tsx';
import { RequestHeader } from './request-header.tsx';
import { signInGrantKind } from './sign-in-grant-kind.tsx';
import { projectRuleKind } from './project-rule-kind.tsx';
import { passwordChangeKind } from './password-change-kind.tsx';
import { signInStopKind } from './sign-in-stop-kind.tsx';
import { sshGrantKind } from './ssh-grant-kind.tsx';
import { cardsWithoutAgenda, pluginIsPaused } from './without-agenda.tsx';
import { RecipeProposalHost } from './recipe-proposal-host.tsx';

type KindClient = AccountsClient & Partial<Pick<PluginClient, 'subscribe'>>;

/** One listed ask that is a card this half draws. */
interface Listed {
  readonly row: RequestRow;
  readonly ref: RequestCardRef;
}

/** What the facts reads found, each only when it could be read. */
interface Found {
  readonly names: ReadonlyMap<string, string>;
  readonly approvals: readonly { readonly id: string; readonly facts: RequestFacts; readonly expiresAt: string }[];
  /** The device codes the daemon holds (none for a device that may not read them); absent when the read failed. */
  readonly codes: readonly DeviceCode[] | undefined;
  readonly accounts: AccountList | undefined;
}

/** The ferret that waits on it: the one that asked, else the one it is about. */
const ferretOf = (row: RequestRow): string | undefined => row.from ?? row.about?.ref;

/** The header of one card from what the reads found; never more than the daemon said. */
function factsOf({ row, ref }: Listed, found: Found, stage: { account: string } | undefined): RequestFacts {
  const ferret = ferretLabel(found.names, row.from);
  if (ref.kind === 'phone-approval') return found.approvals.find(each => each.id === ref.id)?.facts ?? { ferret };
  const list = found.accounts;
  if (list === undefined) return { ferret };
  if (ref.kind === 'recipe-proposal') {
    const model = recipeCardModel(list, ref.signIn, ref.proposal);
    return model.kind === 'ready' || model.kind === 'stale'
      ? { ferret, account: model.who, site: model.place }
      : { ferret };
  }
  const account = list.accounts.find(each => each.id === stage?.account);
  return account === undefined ? { ferret } : { ferret, account: accountTitle(account) };
}

/** The card, drawn: its header line, then the owner's own host (the same one the ask page uses). */
function draw(
  client: AccountsClient,
  listed: Listed,
  facts: RequestFacts,
  hooks: { onDone: () => void },
  addKey: AccountsPasskeys['addKey'] | undefined,
) {
  const { ref } = listed;
  const ferret = ferretOf(listed.row) ?? '';
  return (
    <div className="flex min-w-0 flex-col gap-3" data-request-card={ref.kind}>
      {/* A device code's own card says who asked, for which account and where. */}
      {ref.kind === 'device-code' ? null : <RequestHeader facts={facts} />}
      {ref.kind === 'phone-approval' ? (
        <PhoneApprovalHost approvalId={ref.id} client={client} ferret={ferret} onDone={hooks.onDone} />
      ) : ref.kind === 'device-code' ? (
        <DeviceCodeHost client={client} ferret={ferret} requestId={ref.id} />
      ) : ref.kind === 'recipe-proposal' ? (
        <RecipeProposalHost client={client} onDone={hooks.onDone} proposal={ref.proposal} signIn={ref.signIn} />
      ) : ref.kind === 'copy-save' ? (
        <CopySaveHost client={client} onDone={hooks.onDone} saveId={ref.id} />
      ) : (
        <TwoFactorSeedHost
          client={client}
          item={{ twoFactorSeed: { stage: ref.stage } }}
          onDone={hooks.onDone}
          {...(addKey === undefined ? {} : { addKey })}
        />
      )}
    </div>
  );
}

/** The machine will not show this to this device at all; a step-up it still waits for is not that. */
const isDenied = (reason: unknown): boolean =>
  reason instanceof DaemonCallError && reason.status === 403 && !isStepUpRefusal(reason);

/** The kind over one machine's client. The raise key of an ask never changes, so each is read once per kind. */
export function signInRequestKind(client: KindClient, addKey?: AccountsPasskeys['addKey']): RequestKind {
  const keys = new Map<string, string | undefined>();
  const keyOf = async (ask: string): Promise<string | undefined> => {
    if (keys.has(ask)) return keys.get(ask);
    const key = raiseKeyOf(await client.call(REQUEST_ONE_ROUTE, { params: { ask }, quiet: true }));
    keys.set(ask, key);
    return key;
  };
  return {
    list: async () => {
      let page: unknown;
      try {
        page = await client.call(REQUEST_LIST_ROUTE, { query: REQUEST_LIST_QUERY, quiet: true });
      } catch (reason) {
        // Agenda is off on this machine, so its list is not served: the cards nothing else would say are read from Accounts' own routes.
        if (pluginIsPaused(reason)) return await cardsWithoutAgenda(client);
        throw reason;
      }
      const ours = await Promise.all(
        accountsRows(page).map(async (row): Promise<Listed | undefined> => {
          const ref = requestCardOf(await keyOf(row.ask).catch(() => undefined));
          return ref === undefined ? undefined : { row, ref };
        }),
      );
      const listed = ours.filter((each): each is Listed => each !== undefined);
      if (listed.length === 0) return [];
      // Facts are read quietly, each on its own: one the machine refuses (an unlock it waits for) leaves only its parts out.
      const wants = (kind: RequestCardRef['kind']): boolean => listed.some(each => each.ref.kind === kind);
      const [names, approvals, codes, accounts] = await Promise.all([
        client.call(FERRETS_ROUTE, { quiet: true }).then(ferretNames, () => new Map<string, string>()),
        wants('phone-approval')
          ? listPhoneApprovals(client, { quiet: true }).then(
              list => list.approvals.map(each => ({ id: each.id, facts: phoneFacts(each), expiresAt: each.expiresAt })),
              () => [],
            )
          : [],
        wants('device-code')
          ? listDeviceCodes(client, { quiet: true }).then(
              list => list.requests,
              // A device without the grant can never see the code: no card, never an empty window.
              reason => (isDenied(reason) ? [] : undefined),
            )
          : [],
        wants('recipe-proposal') || wants('two-factor-seed')
          ? readAccounts(client, { quiet: true }).catch(() => undefined)
          : undefined,
      ]);
      const found: Found = { names, approvals, codes, accounts };
      const codeOf = (ref: RequestCardRef): DeviceCode | undefined =>
        ref.kind === 'device-code' ? codes?.find(each => each.id === ref.id) : undefined;
      // A code the daemon no longer holds has nothing to draw; one that could not be read is still said.
      const drawn = listed.filter(
        ({ ref }) => ref.kind !== 'device-code' || codes === undefined || codeOf(ref)?.state === 'waiting',
      );
      return await Promise.all(
        drawn.map(async (each): Promise<RequestCard> => {
          const stage =
            each.ref.kind === 'two-factor-seed'
              ? await readSeedStage(client, undefined, each.ref.stage, { quiet: true }).catch(() => undefined)
              : undefined;
          const facts = factsOf(each, found, stage);
          const { ref } = each;
          const runsOutAt =
            ref.kind === 'phone-approval'
              ? approvals.find(approval => approval.id === ref.id)?.expiresAt
              : codeOf(ref)?.expiresAt;
          return {
            key: each.row.ask,
            ask: each.row.ask,
            // A code, a key or a value stands on each of these: the chat says "Open the request" and never draws them.
            ...(ferretOf(each.row) === undefined ? {} : { from: ferretOf(each.row) as string }),
            pending: true,
            ...(each.row.type === 'notice' ? { raisedAsNotice: true as const } : {}),
            ...(runsOutAt === undefined ? {} : { runsOutAt }),
            raisedAt: each.row.at,
            title: each.ref.kind === 'device-code' ? deviceCodeTitle(codeOf(each.ref)) : REQUEST_TITLE[each.ref.kind],
            // A refused approval says so in its own words; the window then goes by itself.
            ...(each.ref.kind === 'phone-approval' ? { leaveAfterMs: ANSWERED_STAYS_MS } : {}),
            render: ({ onDone }) => draw(client, each, facts, { onDone }, addKey),
          };
        }),
      );
    },
    subscribe: changed => client.subscribe?.(AsksChangedV2, changed) ?? (() => undefined),
  };
}

/** Mounted once per paired machine (`shell.background`): gives that machine's sign-in cards to the Requests modal. Draws nothing. */
export function SignInRequestSource({ daemon, client }: BackgroundViewProps) {
  // The shell's one passkey prompt, bound to this machine: saving a code seed ALWAYS takes a passkey, here as on the ask page.
  const ask = usePasskeyAsk();
  const addKey = useMemo(() => (ask === undefined ? undefined : bindPasskeys(ask, daemon).addKey), [ask, daemon]);
  const kind = useMemo(() => signInRequestKind(client, addKey), [client, addKey]);
  useRegisterRequestKind(daemon, 'accounts.sign-in', kind);
  // A ferret's request to sign in through a chain (W1-9): its own kind, listed by the daemon, with the passkey at strength `passkey`.
  const askGrant = useMemo(
    () => (ask === undefined ? undefined : bindPasskeys(ask, daemon).signInGrant),
    [ask, daemon],
  );
  const grants = useMemo(() => signInGrantKind(client, askGrant), [client, askGrant]);
  const ruleProof = useMemo(
    () => (ask === undefined ? undefined : bindPasskeys(ask, daemon).signInRule),
    [ask, daemon],
  );
  const projectRules = useMemo(() => projectRuleKind(client, ruleProof), [client, ruleProof]);
  useRegisterRequestKind(daemon, 'accounts.sign-in-grant', grants, 'POST /v1/sign-in-grants/:ask/answer');
  // A sign-in the machine stopped (W1-17): its own kind, listed by the daemon with the machine's masked picture of the window.
  const stops = useMemo(() => signInStopKind(client), [client]);
  useRegisterRequestKind(daemon, 'accounts.sign-in-stop', stops, 'POST /v1/sign-in-stops/:id/answer');
  // A password change (W4-1b): a ferret's ask, or the owner's, for ONE yes; the daemon lists the open requests.
  const askChange = useMemo(
    () => (ask === undefined ? undefined : bindPasskeys(ask, daemon).passwordChange),
    [ask, daemon],
  );
  const changes = useMemo(() => passwordChangeKind(client, askChange), [client, askChange]);
  useRegisterRequestKind(daemon, 'accounts.password-change', changes, 'POST /v1/password-changes/:id/answer');

  // A ferret's request to use an SSH key (W3-3b, Ask first): one yes for one server.
  const sshGrants = useMemo(() => sshGrantKind(client), [client]);
  useRegisterRequestKind(daemon, 'accounts.ssh-grant', sshGrants, 'POST /v1/ssh-grants/:ask/answer');
  useRegisterRequestKind(daemon, 'accounts.project-rule-fill', projectRules, 'POST /v1/sign-in-rules/stages');
  return null;
}
