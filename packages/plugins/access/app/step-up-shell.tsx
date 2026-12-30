/**
 * ACCESS'S PASSKEY PROMPT, HANDED TO THE SHELL (G95, G105; `@ferretry/app`'s `PasskeyProvision`).
 *
 * Today's app store built two `StepUpGate`s — the step-up (`403 grant_step_up_required`) and the unlock
 * (`401 unlock_required`) — and gave the carrier router two hooks that asked them on a refusal and resent the request
 * ONCE; `App.tsx` mounted one `StepUpDialog` for each, told both which machine was on screen, and named a machine apart
 * from its twins (`distinctDaemonName`). This is that wiring, moved: the shell's per-daemon client consults
 * {@link accessPasskey}'s handler on every refusal (so every plugin's call asks through the ONE prompt, and none has a
 * second), and the shell mounts its `Prompts` where every page is drawn.
 *
 * The ceremony rides Access's own guarded client (`lib/route-request.ts`): options, the operating system's passkey
 * sheet, the daemon's verdict. Nothing here holds a credential (G100): a verified step-up is a fact the daemon keeps
 * about this device and this copy of the app; no challenge or assertion is stored, and none is logged.
 */

import {
  distinctDaemonName,
  type PairedDaemon,
  type PasskeyAsk,
  type PasskeyHandler,
  type PasskeyNeed,
  type PasskeyPorts,
  type PasskeyProvision,
  type PasskeyRefusal,
  type PromptOrigin,
} from '@ferretry/app';
import {
  CodePublicationPreviewIdSchema,
  CopyAccountsSubjectSchema,
  ImportAccountsSubjectSchema,
  OwnerExportSubjectSchema,
  OwnerValueSubjectSchema,
  PasteRuleStageIdSchema,
  SignInRuleStageIdSchema,
  STEP_UP_REQUIRED_CODE,
  STEP_UP_ACTS,
  type StepUpAct,
  StepUpActSchema,
  StepUpRequiredBodySchema,
  TwoFactorStageIdSchema,
  UNLOCK_REQUIRED_CODE,
} from '@ferretry/core-gate/contract';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { StepUpDialog, UNLOCK_COPY } from './features/step-up/step-up-dialog.tsx';
import { stepUpAct } from './lib/grants.ts';
import { ACCESS_ROUTE_KEYS } from './daemon-scope.tsx';
import { routeRequestClient } from './lib/route-request.ts';
import { PairPhoneHost } from './pair-phone-host.tsx';
import { holdPasskeyReach } from './pair-passkey.ts';
import { holdPasskeySkips, passkeysSkipped } from './lib/passkey-skipped.ts';
import { inlinePasskeyOffered, onInlinePasskeyOffer, provideInlineUnlock } from './lib/inline-passkey-offer.ts';
import {
  fetchSecuritySettings,
  stepUpMinuteSentence,
  stepUpStaysSentence,
  UNLOCK_STAYS_FALLBACK,
  unlockStaysSentence,
} from './lib/security-settings-client.ts';
import {
  describeStepUpFailure,
  firstPasskeyOffer,
  ownerCommandOffer,
  stepUpCeremony,
  unlockCeremony,
} from './lib/step-up-ceremony.ts';
import type { StepUpClient } from './lib/step-up-client.ts';
import { machineNamedLine } from './lib/name-machines.ts';
import { type PromptOrigin as GateOrigin, StepUpGate } from './lib/step-up-gate.ts';
import { type DaemonConnection, type DaemonId, daemonConnection } from './shell-pairing.ts';

/** Said when the ceremony is asked for a machine this device cannot reach right now (no session, or Access paused). */
export const PASSKEY_UNREACHABLE =
  'This device cannot reach this machine right now, so it cannot confirm with a passkey.';

/** Each named act accepts only its own subject; another act's stage never widens its ceremony. */
const SUBJECTS_BY_ACT = new Map<StepUpAct, z.ZodType<string>>([
  [STEP_UP_ACTS.addTwoFactorKey, TwoFactorStageIdSchema],
  [STEP_UP_ACTS.approveSignInRule, SignInRuleStageIdSchema],
  [STEP_UP_ACTS.approvePasteRule, PasteRuleStageIdSchema],
  [STEP_UP_ACTS.allowProfileTargets, PasteRuleStageIdSchema],
  [STEP_UP_ACTS.loosenConfig, z.string().min(1).max(256)],
  [STEP_UP_ACTS.publishCode, CodePublicationPreviewIdSchema],
  [STEP_UP_ACTS.revealValue, OwnerValueSubjectSchema],
  [STEP_UP_ACTS.exportAccounts, OwnerExportSubjectSchema],
  [STEP_UP_ACTS.importAccounts, ImportAccountsSubjectSchema],
  [STEP_UP_ACTS.copyAccounts, CopyAccountsSubjectSchema],
]);
const subjectFor = (act: StepUpAct | undefined, subject: unknown) =>
  (act === undefined ? z.never() : (SUBJECTS_BY_ACT.get(act) ?? z.never())).safeParse(subject);

/** The refusal's machine code, read from a copy of its body; anything else reads as none. */
const codeOf = (body: unknown): unknown =>
  typeof body === 'object' && body !== null ? (body as { readonly code?: unknown }).code : undefined;

/**
 * Whether a refusal is a passkey need, and which (today's `answersWithCode` + `stepUpDemand`). The unlock is a `401`
 * with its code; a step-up is a `403` with its body, whose demand names the act — or, when the demand does not parse,
 * a step-up that still asks and says "this change". `not-granted`, `undetermined` and every other refusal are not a
 * passkey need and raise nothing (G108).
 *
 * A CHALLENGE THE DAEMON ACTUALLY SENDS ALWAYS RAISES THE PROMPT, whatever this app believes about the machine. The
 * "test machine" reading (`passkeysSkipped`) is a cached classification from the last health answer; it only hides what
 * the app OFFERS on its own (the onboarding step, the nudge, the pair offer). A daemon that answers `unlock_required` or
 * `step_up_required` has just said it wants a passkey, so a machine that stopped being a test instance before its health
 * was read again is never left with a refusal and no way to answer it.
 */
export function passkeyNeed(refusal: PasskeyRefusal): PasskeyNeed | undefined {
  if (refusal.status === 401) return codeOf(refusal.body) === UNLOCK_REQUIRED_CODE ? { kind: 'unlock' } : undefined;
  if (refusal.status !== 403) return undefined;
  const named = StepUpRequiredBodySchema.safeParse(refusal.body);
  if (named.success) {
    const { demand } = named.data;
    return {
      kind: 'step-up',
      act: demand.summary === undefined ? stepUpAct(demand) : `${stepUpAct(demand)}. ${demand.summary}`,
      ...(demand.act === undefined ? {} : { actId: demand.act }),
      ...(demand.subject === undefined ? {} : { subject: demand.subject }),
    };
  }
  return codeOf(refusal.body) === STEP_UP_REQUIRED_CODE ? { kind: 'step-up' } : undefined;
}

/** A paired daemon as the gates and the prompt name it. */
const connectionOf = (daemon: PairedDaemon): DaemonConnection =>
  daemonConnection({
    daemonId: daemon.daemon,
    baseUrl: daemon.address,
    deviceId: daemon.deviceId,
    daemonName: daemon.machine,
  });

/** What the shell's origin is in the gate's words (the same two values). */
const gateOrigin = (origin: PromptOrigin): GateOrigin => origin;

/**
 * Builds the step-up gate and the unlock gate over Access's own client, the handler the shell's client consults, and
 * the two prompts. Copied from today's `createAppStore` (`stepUp`, `unlockGate`) and `App.tsx` (the two dialogs).
 */
export function accessPasskey(ports: PasskeyPorts): PasskeyProvision {
  // The daemon-less `/pair` page offers the first passkey over this same lookup (`pair-passkey.ts`).
  holdPasskeyReach(ports.client);
  // Which machines are test instances is the shell's reading of each machine's health, left here for every passkey surface.
  holdPasskeySkips(ports.testMachines);
  const client = async (daemon: DaemonConnection): Promise<StepUpClient> => {
    const routed = ports.client(daemon.daemonId);
    if (routed === undefined) throw new Error(PASSKEY_UNREACHABLE);
    return routeRequestClient(routed, ACCESS_ROUTE_KEYS);
  };
  const ceremonyPorts = { client, credentials: ports.credentials, origin: ports.origin };
  const stepUp = new StepUpGate({
    // The client is read only when a person presses the prompt's button.
    ceremony: stepUpCeremony(ceremonyPorts),
    describe: describeStepUpFailure(ports.origin),
    // A device with no passkey and no window is told the owner's exact command, whichever prompt it meets first.
    ownerCommand: ownerCommandOffer(client),
    // A device with no passkey, inside its window, adds one in place and then confirms with it.
    firstPasskey: firstPasskeyOffer(client),
    // A screen offering that first passkey in place already: nothing unpressed pops over it.
    held: inlinePasskeyOffered,
    // The machine's own window, read once as the prompt opens; a failed read leaves the prompt's neutral words.
    scope: async daemon => {
      const view = await fetchSecuritySettings(await client(daemon));
      return stepUpStaysSentence(view.settings.stepUpWindowMinutes);
    },
    // One ordinary change: its passkey starts the minute, so say what follows ("Always ask" keeps the one-change line).
    ridesScope: async daemon => {
      const view = await fetchSecuritySettings(await client(daemon));
      return stepUpMinuteSentence(view.settings.stepUpWindowMinutes);
    },
  });
  const unlockGate = new StepUpGate({
    ceremony: unlockCeremony(ceremonyPorts),
    describe: describeStepUpFailure(ports.origin),
    // A device with no passkey, inside its window, is offered to set one up rather than sent elsewhere.
    firstPasskey: firstPasskeyOffer(client),
    ownerCommand: ownerCommandOffer(client),
    held: inlinePasskeyOffered,
    // The machine's own number, read once as the prompt opens (an exempt route, so it answers before an unlock).
    scope: async daemon => {
      try {
        const view = await fetchSecuritySettings(await client(daemon));
        return unlockStaysSentence(view.settings.unlockValidityHours);
      } catch {
        return UNLOCK_STAYS_FALLBACK;
      }
    },
  });

  onInlinePasskeyOffer(() => {
    stepUp.recheck();
    unlockGate.recheck();
  });
  // The card that has just added the first passkey runs the unlock itself, as the next step on the same card (S-11), through
  // this gate so every request waiting on the machine is answered; a machine that does not unlock on opening needs none.
  provideInlineUnlock({
    needed: async connection => {
      try {
        return (await fetchSecuritySettings(await client(connection))).settings.unlockOnOpen;
      } catch {
        return true;
      }
    },
    run: connection => unlockGate.confirmInline(connection),
  });

  const handler: PasskeyHandler = {
    need: passkeyNeed,
    confirm: async (daemon, need, origin, signal) => {
      const connection = connectionOf(daemon);
      if (need.kind === 'unlock') return await unlockGate.require(connection, undefined, gateOrigin(origin));
      const actId = need.actId === undefined ? undefined : StepUpActSchema.safeParse(need.actId);
      if (actId?.success === false || (actId === undefined && need.subject !== undefined)) return false;
      const subject = need.subject === undefined ? undefined : subjectFor(actId?.data, need.subject);
      if (subject?.success === false) return false;
      return await stepUp.require(
        connection,
        need.act,
        gateOrigin(origin),
        actId?.success === true ? actId.data : undefined,
        subject?.data,
        undefined,
        // Only a step-up lets its asker leave: the unlock's list of locked machines must not lose a machine because a page went.
        signal,
      );
    },
    ask: async (daemon: PairedDaemon, request: PasskeyAsk) => {
      // A test machine has no passkey: the confirmation is answered yes without a ceremony, and that daemon
      // (which skips every fresh and stored proof too) accepts the act directly.
      if (passkeysSkipped(daemon.daemon)) return true;
      // A bound ask the gate cannot stamp is refused here, never asked unbound: the save would refuse it anyway.
      const actId = request.actId === undefined ? undefined : StepUpActSchema.safeParse(request.actId);
      if (actId?.success === false || (actId === undefined && request.subject !== undefined)) return false;
      const subject = request.subject === undefined ? undefined : subjectFor(actId?.data, request.subject);
      if (subject?.success === false) return false;
      return await stepUp.require(
        connectionOf(daemon),
        request.act,
        'explicit',
        actId?.data,
        subject?.data,
        request.words,
      );
    },
    focus: daemon => {
      const onScreen = daemon as DaemonId | null;
      stepUp.focus(onScreen);
      unlockGate.focus(onScreen);
    },
    locked: () => unlockGate.waitingDaemons(),
    subscribe: listener => unlockGate.subscribe(listener),
  };

  function Prompts() {
    const snapshot = useSyncExternalStore(ports.daemons.subscribe, ports.daemons.snapshot, ports.daemons.snapshot);
    // G95: a prompt names WHICH machine is asking, told apart from a twin by its address.
    const machineName = useCallback(
      (daemonId: string): string => {
        const record = snapshot.daemons.find(candidate => candidate.daemon === daemonId);
        return record === undefined ? 'This machine' : distinctDaemonName(record, snapshot.daemons);
      },
      [snapshot],
    );
    // The sheet of an accounts copy says where they came from as "Name (full id)": the record is found by the exact id in
    // THIS device's paired list, the name is what that machine calls itself, so the id always stands beside it.
    const describeLine = useMemo(
      () =>
        machineNamedLine(
          new Map(snapshot.daemons.map(record => [record.daemon, distinctDaemonName(record, snapshot.daemons)])),
        ),
      [snapshot],
    );
    return (
      <>
        {/* One passkey prompt for the whole app: any daemon request refused for want of a step-up raises it. */}
        <StepUpDialog describeLine={describeLine} gate={stepUp} machineName={machineName} />
        {/* The same prompt, for a machine that asks for a passkey on opening (`unlock_required`). */}
        <StepUpDialog gate={unlockGate} copy={UNLOCK_COPY} machineName={machineName} />
        {/* "Pair a phone" from the command bar opens its sheet here, over whatever page the person is on. */}
        <PairPhoneHost ports={ports} />
      </>
    );
  }

  return { handler, Prompts };
}
