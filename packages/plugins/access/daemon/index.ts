import { ownerValueAlert } from './lib/push/owner-value-alert.ts';
import type { AskFull } from '@ferretry/core-asks/contract/v2';
import { ACCEPTED_HOSTED_APP_ORIGINS, CORE_IDS } from '@ferretry/kernel/contract';
import { implementDaemon, perNeeder } from '@ferretry/kernel/manifest';
import { StepUpStages, WORKER_KEY_ROTATION_ROUTE } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { type AccessHost, AccessRuntime } from './runtime.ts';
import { pairingRedirectBoot } from './adapters/pairing/boot-redirect-sweep.ts';
import { StateAskBuzzLedger } from './adapters/push/state-ask-buzz-ledger.ts';
import { pairAskToolHandler } from './lib/pair-asks/tool.ts';
import { AskBuzzer } from './lib/push/ask-buzz.ts';
import { raisedSince } from './lib/push/ask-buzz-moment.ts';
import { notificationsDoctor } from './lib/push/health.ts';
import { accessPortFor } from './lib/push/reach.ts';

/**
 * The facts no port gives Access yet (see {@link AccessHost}): the app origins a passkey may answer for, and the
 * Ed25519 check a key rotation's proof needs. The daemon identity and the client's command name come from
 * `ctx.kernel.identity` inside the runtime.
 */
const pendingHost: AccessHost = {
  allowedOrigins: () => ACCEPTED_HOSTED_APP_ORIGINS,
  ed25519: {
    verifyEd25519: async (publicKeySpki, signature, message) => {
      try {
        const key = await crypto.subtle.importKey('spki', new Uint8Array(publicKeySpki), { name: 'Ed25519' }, false, [
          'verify',
        ]);
        return await crypto.subtle.verify('Ed25519', key, new Uint8Array(signature), new Uint8Array(message));
      } catch {
        return false;
      }
    },
  },
};

/** Access's daemon half (§2.3): pairing, devices, passkeys, unlock, grants per device, push enrolments. */
export default implementDaemon(manifest, {
  build: ctx => {
    const access = new AccessRuntime({
      kernel: ctx.kernel,
      gate: ctx.needs.gate,
      hosts: {
        enroll: async input => (await ctx.uses.hosts.current()?.enroll(input)) ?? { ok: false, refusal: 'not-saved' },
      },
      connections: () => ctx.uses.connections.current(),
      host: pendingHost,
      asks: () => ctx.needs.asks,
      stages: act => {
        const provided = ctx.hooks.provider(StepUpStages, act);
        return provided === 'unavailable' ? undefined : provided;
      },
    });
    const route = (key: string) => access.handler(key);
    // An answer made on the ask's item anywhere else changes nothing: the yes is the person's own code on their own screen.
    ctx.needs.asks.registerSource({
      apply: async () => ({
        refused:
          'Allow and No work only on the request, on a device that may add devices. An answer on this page changes nothing.',
      }),
    });
    void access.pairAsks.sweep();
    const askBuzzer = new AskBuzzer({
      ledger: new StateAskBuzzLedger(ctx.kernel.state),
      buzz: async (words, cancelled) => await access.buzzUnlessCancelled(words, cancelled),
      now: () => ctx.kernel.clock.now(),
      warn: message => ctx.kernel.log.warn(message),
    });
    const started = ctx.kernel.clock.now();
    /** What the owner decides in a plugin's new item about a task: that work stands still until he looks. */
    const decisionIn = async (ask: AskFull) => {
      if (ask.type !== 'agenda' || ask.raisedBy !== 'daemon' || !raisedSince(ask, started)) return undefined;
      const decision = await ctx.needs.asks.decisionOf?.(ask.id).catch(() => undefined);
      if (decision === undefined) return undefined;
      const agendaOn = ctx.kernel.plugins.inventory().some(plugin => plugin.id === 'agenda' && plugin.on);
      return { ...decision, agendaOn };
    };
    return {
      ...pairingRedirectBoot(),
      routes: {
        'POST /v1/pair/code': route('POST /v1/pair/code'),
        'DELETE /v1/pair/code/:pairingId': route('DELETE /v1/pair/code/:pairingId'),
        'GET /v1/pair/code/:pairingId': route('GET /v1/pair/code/:pairingId'),
        'GET /v1/pair/asks': route('GET /v1/pair/asks'),
        'POST /v1/pair/asks/answer': route('POST /v1/pair/asks/answer'),
        'GET /v1/pair/devices': route('GET /v1/pair/devices'),
        'DELETE /v1/pair/devices/:deviceId': route('DELETE /v1/pair/devices/:deviceId'),
        'PATCH /v1/pair/devices/:deviceId/grants': route('PATCH /v1/pair/devices/:deviceId/grants'),
        'PATCH /v1/pair/devices/:deviceId/unlock': route('PATCH /v1/pair/devices/:deviceId/unlock'),
        'GET /v1/pair/identity': route('GET /v1/pair/identity'),
        'POST /v1/pair/redirect': route('POST /v1/pair/redirect'),
        'GET /v1/passkeys': route('GET /v1/passkeys'),
        'POST /v1/passkeys': route('POST /v1/passkeys'),
        'POST /v1/passkeys/failure': route('POST /v1/passkeys/failure'),
        'POST /v1/passkeys/options': route('POST /v1/passkeys/options'),
        'POST /v1/passkeys/registration-window': route('POST /v1/passkeys/registration-window'),
        'GET /v1/push/subscriptions': route('GET /v1/push/subscriptions'),
        'POST /v1/push/subscriptions': route('POST /v1/push/subscriptions'),
        'DELETE /v1/push/subscriptions/:pushId': route('DELETE /v1/push/subscriptions/:pushId'),
        'GET /v1/push/vapid': route('GET /v1/push/vapid'),
        'POST /v1/step-up': route('POST /v1/step-up'),
        [WORKER_KEY_ROTATION_ROUTE]: route(WORKER_KEY_ROTATION_ROUTE),
        'POST /v1/step-up/minute': route('POST /v1/step-up/minute'),
        'POST /v1/step-up/options': route('POST /v1/step-up/options'),
        'POST /v1/unlock': route('POST /v1/unlock'),
        'POST /v1/unlock/options': route('POST /v1/unlock/options'),
      },
      tools: { pair_ask: pairAskToolHandler(access.pairAsks) },
      subscribers: {
        'gate.owner-value-disclosed': async event => await ownerValueAlert(access.port, event),
        // A raise, a close or a change: an ask that is a buzzing moment (a card's ask, a decision about a task, a notice that asked for the phone)
        // makes its one buzz.
        // A change that names no ask (machine-wide) is not a raise, so it buzzes nothing.
        'asks.v2.changed': async ({ ask }) => {
          if (ask === undefined) return;
          const full = await ctx.needs.asks.show(ask).catch(() => undefined);
          if (full === undefined || full.state !== 'open') return void (await askBuzzer.settle(ask));
          await askBuzzer.buzz({ ...full, decision: await decisionIn(full) });
        },
      },
      // Whether this daemon can buzz a phone (today's `notifications` row): enrolled devices and the newest push.
      doctor: { notifications: notificationsDoctor(() => access.pushHealth()) },
      provides: {
        pairingWindow: access.pairingWindow,
        // Each plugin is handed its own port: `clear` is narrowed to the lines of its own namespace (docs/notifications.md).
        access: perNeeder(needer =>
          accessPortFor(access.port, needer.id, (CORE_IDS as readonly string[]).includes(needer.id)),
        ),
      },
      hooks: {
        'credentials:device': access.credentials,
        'step-up:device': access.witness,
        'session.modes:device': access.deviceMode,
        'session.modes:pair': access.pairMode,
      },
    };
  },
});
