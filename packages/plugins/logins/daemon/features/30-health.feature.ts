import {
  LoginChanged,
  LoginsRequestReminders,
  LoginsToolRenewals,
  RenewNowAnswerSchema,
  type HarnessLoginFlow,
  type LoginId,
} from '../../contract/index.ts';
import { StateLoginHealth } from '../adapters/credentials/state-login-health.ts';
import { AskAhead, type AskAheadFlows, askAheadAsks, type FlowSeen } from '../lib/health/ask-ahead.ts';
import { registerHealth } from '../lib/health/index.ts';
import { QuotaClock } from '../lib/health/quota-clock.ts';
import { activeDisable } from '../lib/shared/disabled.ts';
import { ToolRenewals } from '../lib/health/tools.ts';
import { type LoginsFeature, built } from './types.ts';

/** A flow's state, as far as keeping it ready needs it. */
const seen = (flow: HarnessLoginFlow): FlowSeen => ({
  flowId: flow.flowId,
  ...(flow.resumed === undefined ? {} : { resumed: flow.resumed }),
  state: flow.state.startsWith('awaiting') ? 'awaiting' : (flow.state as Exclude<FlowSeen['state'], 'awaiting'>),
});

/**
 * LOGIN HEALTH: the job that keeps each login's sign-in counter and ended level, renewing a login with its harness's own
 * command. It is built once the credentials service it reads through exists; rows and kinds reach it lazily through
 * `late.health`. After the agent logins, in the same pass, come the tools (W1-20 part B) and then asking ahead about whatever needs
 * a person (W1-21); the sign-in flows it keeps ready are the `sign-in` feature's, read when they are needed.
 */
export default {
  id: 'health',
  register: f => {
    const credentials = built(f.late.credentials, 'credentials service');
    const tools = new ToolRenewals({
      // Looked up on every pass: with nothing in the slot (no Tools) there is no tool to renew.
      tools: () => {
        const source = f.hooks.provider(LoginsToolRenewals, 'tools');
        return source === 'unavailable' ? undefined : source;
      },
      clock: f.kernel.clock,
      warn: (message, fields) => f.kernel.log.warn(message, fields),
    });
    const askAhead = new AskAhead({
      daemonId: f.kernel.identity.daemonId,
      // The reminder is the sender's (Agenda fills the slot), looked up when one is due: none there, none sent.
      push: async ref => {
        const sender = f.hooks.provider(LoginsRequestReminders, 'agenda');
        return sender === 'unavailable'
          ? undefined
          : await sender.remind({ key: `signin:renewals:${ref}`, request: ref });
      },
      asks: () => askAheadAsks(f.uses.asks.current()),
      agent: async () => await built(f.late.health, 'health job').health.needsYouSoon(),
      labelOf: async id => (await credentials.list()).logins.find(login => login.id === id)?.label,
      tools: () => tools.askItems(),
      flows: (): AskAheadFlows | undefined => {
        const harness = f.late.harnessLogin;
        if (harness === undefined) return undefined;
        return {
          start: async (loginId, restart) =>
            seen(
              await harness.startForLaunch({
                loginId: loginId as LoginId,
                ...(restart ? { restart: true as const } : {}),
              }),
            ),
          status: async flowId => seen(await harness.status(flowId)),
          cancel: async flowId => {
            await harness.cancel(flowId);
          },
        };
      },
      clock: f.kernel.clock,
      warn: (message, fields) => f.kernel.log.warn(message, fields),
    });
    const catalog = built(f.late.catalog, 'logins catalog');
    const status = built(f.late.status, 'status service');
    const quotaClock = new QuotaClock(
      {
        // Held by Ferretry only, never the terminal's own sign-in, and nobody is asked for a login that is switched off.
        logins: async () =>
          (await catalog.entries()).entries
            .filter(
              ({ credential, resolution }) =>
                resolution.store === 'ferretry' &&
                !('unavailable' in resolution) &&
                activeDisable(credential.disabled, f.kernel.clock.nowMs()) === undefined,
            )
            .map(entry => entry.id),
        readAt: async id => (await status.view(await catalog.entry(id), { settled: true })).usage.at,
        read: async id => {
          const answer = await status.readByClock(await catalog.entry(id)).finally(() => credentials.forgetKeptLists());
          // Listed at once, so a new number is told now and not when somebody happens to look.
          if (answer.kind === 'asked') await credentials.list({ settled: true }).catch(() => undefined);
          return answer;
        },
        readAgain: id => f.kernel.events.publish(LoginChanged, { loginId: id as LoginId, change: 'status' }),
      },
      f.kernel.clock,
    );
    f.late.health = registerHealth(f.daemon, {
      catalog,
      status,
      renew: (id, signal, canStart) => credentials.renewAhead(id, signal, canStart),
      forgetLists: () => credentials.forgetKeptLists(),
      store: new StateLoginHealth(f.kernel.state),
      // After the agent logins, in the same pass and in this order: the installed tools, asking ahead, then the numbers that are old. MCP servers join later.
      groups: [tools, askAhead, quotaClock],
    });
    const registered = f.late.health;
    return {
      port: {
        // The answer is parsed on the way out: a closed word and a closed reason, nothing else can leave this door.
        renewNow: async (id, options) =>
          RenewNowAnswerSchema.parse(await registered.health.renewNow(String(id), String(options.reporter))),
        observeForMove: async ids => await credentials.observeForMove(ids.map(String)),
      },
    };
  },
} satisfies LoginsFeature;
