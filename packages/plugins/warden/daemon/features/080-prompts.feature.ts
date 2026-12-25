import type { DrivenAssist } from '../lib/driven-keys.ts';
import { MechanicalPrompts } from '../lib/mechanical-prompts.ts';
import { trustedPromptFolder } from '../adapters/trusted-prompt-folder.ts';
import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { episodeFingerprint, StateMachineMembers } from '../adapters/index.ts';
import { agendaDialogNotices, dialogWait } from '../dialogs.ts';
import { watchableDialogs } from '../login-ended-dialog.ts';
import { ferretCommandPrompt } from '../command-prompt.ts';
import { dialogRuleSource, ferretClearPane, type SayHint } from '../dialog-clear.ts';
import { hintSay } from '../hint-say.ts';
import { isTerminalStatus } from '../lib/types.ts';
import { isDriven, stateAllows } from '../lib/interactive-gate.ts';
import { ferretScreenState, unreadOf } from '../screen-state.ts';
import { dialogRulesView } from '../dialog-learn.ts';
import { builtInDialogRules } from '../dialog-rules-source.ts';
import { apartFromHooksReview } from '../lib/hooks-trust.ts';
import { DIALOG_CLEAR_REF, type DialogClearPorts, knownWords, WardenDialogClear } from '../lib/dialog-clear.ts';
import { DIALOG_WATCH_REF, WardenDialogWatch } from '../lib/dialog-watch.ts';
import { DialogLearnRefused } from '../lib/dialog-learn.ts';
import { COMMAND_PROMPT_REF, type CommandPromptInput, WardenCommandPrompts } from '../lib/command-prompt.ts';
import { DECLINE_ENDS_REF, DeclineEnds } from '../lib/decline-ends.ts';
import { decideCommand } from '../lib/command-decide.ts';
import { fyRmFolder, localLiveFerrets } from '../adapters/fy-rm-folder.ts';
import { FyRmHints } from '../lib/fy-rm-hint.ts';
import { commandOverrules } from '../adapters/command-overrules.ts';
import { contributeRoutes } from '../lib/feature-routes.ts';
import { commandOverruleRoutes } from '../adapters/command-overrule-routes.ts';
import { permissionHookRoutes } from '../adapters/permission-hook-routes.ts';
import { WardenPermissionHook } from '../lib/permission-hook.ts';
import { ownPaneViewers, sideTerminalViewers } from '../lib/terminal-holds.ts';
import { type WardenContext, type WardenBindings, WARDEN_DIALOG_TICK_SECONDS, stopwatch } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { WardenApi } from '../subsystem-types.ts';

function register({
  host,
  kernel,
  ferrets,
  conversation,
  nowMs,
  agenda,
  nowIso,
  acted,
  terminals,
  browsers,
  fleetNow,
  currentConfig,
  late,
}: Pick<
  WardenContext,
  | 'host'
  | 'kernel'
  | 'ferrets'
  | 'conversation'
  | 'nowMs'
  | 'agenda'
  | 'nowIso'
  | 'acted'
  | 'terminals'
  | 'browsers'
  | 'fleetNow'
  | 'currentConfig'
> & {
  readonly late: Pick<WardenBindings, 'service' | 'leadTeller' | 'dialogProposals' | 'dialogLearn' | 'outage'>;
}) {
  // ── dialog watch: a ferret parked on a harness screen nothing pre-answered is told to the owner ONCE per episode ───
  // Not a flag and not a sweep step: a rule over the dialog Ferrets already recorded (`dialog-watch.ts`).
  // A screen a rule knows how to leave is left in the same look, before the owner is told of anything (`dialog-clear.ts`).
  // ONE verdict, the shared one: a key's last confirmation reads it synchronously (`offlineKnown`, never a probe), so a newer test by any other
  // Warden caller is seen at once and its true age is kept. The provider probe stays OUTSIDE the key lane (`offlineNow`, asked before it).
  const offlineKnown = (): boolean => late.outage?.offlineKnown() === true;
  const offlineNow = async (): Promise<boolean> => (await late.outage?.offlineNow()) ?? false;
  const builtInRules = builtInDialogRules(host.dialogRules ?? (() => []), (type, data) => kernel.log.info(type, data));
  // A ferret the owner drives is pressed only while idle and unheld: the same reads the stuck ladder makes, plus a typing look.
  // One journal line whenever what a ferret's screen reads changes, with the FIVE facts that decided it (`unread` = could not be proved):
  // a driven ferret that is never pressed says which fact it could not read.
  const lastScreenRead = new Map<string, string>();
  const screenStateOf = ferretScreenState(
    ferrets,
    {
      accountsHold: id => host.accounts?.()?.ownerHold?.(id),
      // SIDE terminals the ferret opened, and its OWN pane (the app's Console, a `tmux attach`): the same two reads the stuck ladder makes
      // (`terminal-holds.ts`). A read that cannot be proved is `undefined`, which is held.
      viewers: async id => await sideTerminalViewers(terminals(), id as FerretId),
      ownPane: async id =>
        await ownPaneViewers(terminals(), id as FerretId, async ferret => await ferrets.handle(ferret)),
      // No Browsers plugin: no page to hold. A plugin that cannot answer is an unread fact.
      pages: async id => (browsers() === undefined ? 0 : (await browsers()?.pagesOf(id as FerretId))?.length),
    },
    nowMs,
    (sessionId, state, facts) => {
      const line = `${state} ${JSON.stringify(facts)}`;
      if (lastScreenRead.get(sessionId) === line) return;
      lastScreenRead.set(sessionId, line);
      kernel.log.info('fleet.warden_screen_read', { sessionId, state, ...facts, unread: unreadOf(facts) });
    },
  );
  // The proof every key in a ferret the owner drives passes, and the one Activity line it leaves (`driven-keys.ts`).
  const driven: DrivenAssist = {
    screen: screenStateOf,
    memory: new StateMachineMembers(kernel.state, 'warden:driven-keys'),
    note: ({ sessionId, outcome, detail, reason }) => {
      acted(sessionId, 'nudge', outcome);
      void late.service
        .noteAct({ at: nowIso(), sessionId, action: 'nudge', outcome, by: 'warden', actor: 'auto', detail, reason })
        .catch(error => kernel.log.info('fleet.warden_driven_note_failed', { reason: String(error).slice(0, 200) }));
    },
    record: (type, data) => kernel.log.info(type, data),
    nowMs,
  };
  const mayNudge = async (): Promise<boolean> => !(await offlineNow());
  const dialogRules = dialogRuleSource(kernel.config, builtInRules);
  // One row per screen Warden leaves on its own: the same Activity line for the rule clear and the trust-folder keys.
  const dismissed: DialogClearPorts['acted'] = (sessionId, action, outcome, detail) => {
    acted(sessionId, action, outcome);
    void late.service
      .noteAct({ at: nowIso(), sessionId, action, outcome, by: 'warden', actor: 'auto', detail })
      .catch(error => kernel.log.info('fleet.warden_dialog_dismiss_unlisted', { reason: String(error).slice(0, 200) }));
  };
  // The hint after a decline goes through Conversation's verified send as the Warden (never as the owner or a ferret): its ledger drops a
  // repeat of one `sendId`, a busy ferret's hint is ONE queued message, and a dead ferret's is refused and forgotten.
  const sayHint: SayHint = hintSay(conversation, fleetNow);
  const pane = ferretClearPane(ferrets, mayNudge, sayHint);
  const mechanical = new MechanicalPrompts({
    offlineNow,
    offlineKnown,
    acted: dismissed,
    frame: pane.frame,
    key: pane.key,
    read: async id => knownWords(await pane.words?.(id)),
    folder: trustedPromptFolder(ferrets, () => host.projects?.()),
    live: async () => (await ferrets.list({ live: true })).map(ferret => ferret.id),
    screenState: screenStateOf,
    memory: new StateMachineMembers(kernel.state, 'warden:mechanical-prompts'),
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
  });
  const newDialogClear = (ref: string, armed?: () => boolean, inheritedRef?: string): WardenDialogClear =>
    new WardenDialogClear({
      offlineNow,
      offlineKnown,
      acted: dismissed,
      ...(armed === undefined ? {} : { armed }),
      ...(inheritedRef === undefined ? {} : { inherited: new StateMachineMembers(kernel.state, inheritedRef) }),
      rules: dialogRules.rules,
      builtIn: dialogRules.isBuiltIn,
      screenState: screenStateOf,
      nudgeOf: ruleId => builtInRules.nudgeOf(ruleId),
      ...ferretClearPane(ferrets, mayNudge, sayHint),
      nowMs,
      sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
      memory: new StateMachineMembers(kernel.state, ref),
      record: (type, data) => kernel.log.info(type, data),
    });
  const dialogClear = newDialogClear(DIALOG_CLEAR_REF);
  const decisions = host.decisions;
  const overrules = commandOverrules(
    kernel,
    () => (host.monotonicMs ?? stopwatch.monotonicMs)(),
    ferrets,
    conversation,
  );
  // A launch announced for a ferret ends every open refusal and grant of it: a launch handle can repeat across launches.
  host.launchListeners?.push((ferret, left) => (left ? overrules.forget(ferret) : overrules.dropFerret(ferret)));
  const fingerprint = episodeFingerprint(kernel.state);
  const trashHints = new FyRmHints({
    folder: fyRmFolder(ferrets),
    live: localLiveFerrets(ferrets),
    fingerprint,
  });
  // Claude's own permission hook: the Yes of a plain read on a REAL Claude, asked of the daemon by the call itself (`lib/permission-hook.ts`).
  const permissionHook = new WardenPermissionHook({
    enabled: async () => (await currentConfig()).enabled,
    offlineNow,
    ferret: async id => {
      const session = (await fleetNow()).find(each => each.config.id === id);
      return session === undefined
        ? undefined
        : { alive: !isTerminalStatus(session.state.status), driven: isDriven(session.config.mode) };
    },
    screenAllows: async id => stateAllows(await screenStateOf(id)) === 'press',
    nowMs,
    acted: (sessionId, action, outcome, detail) => {
      acted(sessionId, action, outcome);
      void late.service
        .noteAct({ at: nowIso(), sessionId, action, outcome, by: 'warden', actor: 'auto', detail })
        .catch(error => kernel.log.info('fleet.warden_permission_hook_unlisted', { reason: String(error).slice(0, 200) }));
    },
    record: (type, data) => kernel.log.info(type, data),
  });
  const commandPrompts = new WardenCommandPrompts({
    hookAllowed: (id, command) => permissionHook.allowedNow(id, command),
    offlineNow,
    offlineKnown,
    overrule: {
      matching: async (id, read) =>
        read.launch === undefined || read.command === undefined
          ? undefined
          : await overrules.matching(id, read.launch, read.command),
      take: async (refusal, id, read) =>
        read.launch !== undefined &&
        read.command !== undefined &&
        (await overrules.take(refusal, id, read.launch, read.command)),
      remember: async (id, read, masked, generation) => {
        if (read.launch !== undefined && read.command !== undefined)
          await overrules.remember(id, read.launch, read.command, masked, generation);
      },
      generation: id => overrules.generation(id),
      pressed: async id => await overrules.pressed(id),
      restore: async id => await overrules.restore(id),
    },
    ...ferretCommandPrompt(ferrets, conversation),
    screenState: screenStateOf,
    ...ferretClearPane(ferrets, mayNudge, sayHint),
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    nowMs,
    alive: async id => {
      const session = (await fleetNow()).find(each => each.config.id === id);
      return session === undefined ? undefined : !isTerminalStatus(session.state.status);
    },
    fingerprint,
    deleteHint: async (sessionId, command) => await trashHints.hint(sessionId, command),
    ends: new DeclineEnds(new StateMachineMembers(kernel.state, DECLINE_ENDS_REF)),
    memory: new StateMachineMembers(kernel.state, COMMAND_PROMPT_REF),
    ...(decisions === undefined
      ? {}
      : {
          later: async (input: CommandPromptInput) =>
            await decideCommand({ ask: async request => await decisions.decide(request) }, input),
        }),
    acted: (sessionId, action, outcome, detail, by) => {
      acted(sessionId, action, outcome);
      void late.service
        .noteAct({ at: nowIso(), sessionId, action, outcome, by: 'warden', actor: by ?? 'auto', detail })
        .catch(error =>
          kernel.log.info('fleet.warden_command_prompt_unlisted', { reason: String(error).slice(0, 200) }),
        );
    },
    record: (type, data) => kernel.log.info(type, data),
    left: (sessionId, why) => kernel.log.info('fleet.warden_command_left', { sessionId, why }),
  });
  // The ferrets on the hooks review screen this look: not this feature's to clear, so their receipts are kept (200 honours them).
  let onHooksReview: readonly string[] = [];
  const dialogWatch = new WardenDialogWatch({
    offlineNow,
    // Codex's hooks review screen is the hooks trust feature's alone (`200-hooks-trust.feature.ts`): neither cleared nor told here.
    dialogs: async () => {
      const all = await watchableDialogs(ferrets, fleetNow);
      const rest = apartFromHooksReview(all);
      const kept = new Set(rest.dialogs);
      onHooksReview = all.dialogs.filter(each => !kept.has(each)).map(each => each.sessionId);
      return rest;
    },
    memory: new StateMachineMembers(kernel.state, DIALOG_WATCH_REF),
    notices: agendaDialogNotices(agenda),
    wait: dialogWait(agenda),
    openNotices: async () => await agenda.openDialogNotices(),
    clear: {
      clear: async (dialogs, standing = dialogs, unreadable = []) => {
        const first = await mechanical.clear(dialogs);
        const remaining = await dialogClear.clear(first.toTell, standing, [...unreadable, ...onHooksReview]);
        return { toTell: remaining.toTell, cleared: first.cleared + remaining.cleared };
      },
    },
    prompts: commandPrompts,
    // A prompt of an autonomous ferret that Warden cannot answer and that has stood: its LEAD hears once (never an owner card).
    // The lead is told through the teller's LEAD-ONLY delivery: it is kept and retried until a lead takes it, never put on the owner's list.
    episode: () => String(nowMs()),
    lead: async (watched, episode) =>
      (await late.leadTeller.tell({
        sessionId: watched.sessionId,
        causeKey: `prompt:${watched.dialog.id}:${episode}`,
        cause: { kind: 'prompt_stuck', why: { code: 'standing' } },
      })) !== 'unsent',
    record: (type, data) => kernel.log.info(type, data),
  });
  const port: Partial<WardenApi> = {
    dialogs: {
      rules: async () => await dialogRulesView(kernel.config, late.dialogProposals, builtInRules),
      learn: async request => {
        const address = await ferrets.resolve(request.ferret);
        if (address.kind !== 'ferret')
          throw new DialogLearnRefused(address.kind === 'ambiguous' ? address.message : `no ferret ${request.ferret}.`);
        return request.confirm === true
          ? await late.dialogLearn.confirm(address.id)
          : await late.dialogLearn.learn(address.id, request.row);
      },
    },
  };
  contributeRoutes(host.routes, commandOverruleRoutes(overrules));
  contributeRoutes(host.routes, permissionHookRoutes(permissionHook));
  return {
    bindings: { builtInRules, newDialogClear, driven },
    port,
    lifecycleOrder: 3,
    arm: (stopped: () => boolean) => {
      // The dialog look: its own tick (the liveness one needs Terminals), one at a time, off with the Warden.
      let dialogLooking = false;
      const lookForDialogs = async (): Promise<void> => {
        if (dialogLooking || stopped()) return;
        dialogLooking = true;
        try {
          await dialogWatch.look((await currentConfig()).enabled);
        } catch (error) {
          kernel.log.warn('warden: a dialog look failed', { error: String(error) });
        } finally {
          dialogLooking = false;
        }
      };
      const stopDialogs = kernel.clock.every(
        milliseconds(WARDEN_DIALOG_TICK_SECONDS * 1000),
        () => void lookForDialogs(),
      );

      return { stopTick: stopDialogs };
    },
  };
}

export default {
  id: 'prompts',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
