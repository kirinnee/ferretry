/** One machine for the stray-login catcher: the REAL Warden subsystem, one ferret parked on the harness's "login ended" screen. */
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from './asks.ts';
import { fakeKernel, wardenConfig } from './kernel.ts';

/** The catcher's own tick. */
const TICK = 30_000;
const AT = '2026-12-19T17:00:00.000Z' as never;

export interface StrayWorld {
  /** What Logins answers to renew-now; absent: a Logins that offers none. */
  readonly outcome?: string | undefined;
  readonly state?: 'idle' | 'stopped';
  readonly mode?: 'auto' | 'interactive';
  /** People looking at a side terminal of the ferret's, read live. */
  readonly viewers?: () => number;
  /** The Kernel says the machine is overloaded, read live. */
  readonly overloaded?: () => boolean;
}

export function strayWorld(options: StrayWorld = {}) {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-19T18:00:00.000Z' });
  const ferrets = new FakeFerrets();
  const conversation = fakeConversation();
  const sendCalls: string[] = [];
  const send = conversation.send.bind(conversation);
  conversation.send = async (ferret, caller, request) => {
    sendCalls.push(ferret);
    return await send(ferret, caller, request);
  };
  const { asks, store } = wardenAsks();
  ferrets.add({
    id: ferretId('f1'),
    mode: options.mode ?? 'auto',
    state: options.state ?? 'idle',
    stateAt: AT,
    login: 'work' as never,
  });
  ferrets.setPrompt(ferretId('f1'), {
    dialog: {
      id: '0123456789abcdef',
      harness: 'claude',
      kind: 'login-ended',
      title: 'Your login has ended. Please run /login.',
      options: [],
      escape: 'dismiss',
    },
  });
  const renewals: string[] = [];
  const logins = {
    list: async () => ({ logins: [{ id: 'work', signInCounter: 3, status: {}, usage: {} }] }),
    ...(options.outcome === undefined
      ? {}
      : {
          renewNow: async (login: string, asked: { readonly reporter: string }) => {
            renewals.push(`${login}:${asked.reporter}`);
            return { outcome: options.outcome as string };
          },
        }),
  };
  const view = () => ({
    id: '0123456789ab',
    sessionId: 'f1',
    title: 'shell',
    state: 'running' as const,
    cols: 80,
    rows: 24,
    viewers: options.viewers?.() ?? 0,
    ...((options.viewers?.() ?? 0) === 0 ? { idleDeadline: AT } : {}),
    createdAt: AT,
    lastActivityAt: AT,
  });
  const subsystem = createWardenSubsystem({
    kernel:
      options.overloaded === undefined
        ? fake.kernel
        : ({
            ...fake.kernel,
            loop: {
              ...fake.kernel.loop,
              machineHold: () => ({ shedOptional: options.overloaded?.() === true, holdStarts: false, reason: 'load' }),
            },
          } as never),
    accounts: () => ({ ownerHold: () => false }) as never,
    logins: () => logins,
    ferrets,
    conversation,
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => fakeRuntimes(),
    terminals: () => fakeTerminals(options.viewers === undefined ? [] : [view()]),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  });
  const disarm = subsystem.arm() as unknown as () => void;
  return {
    asks,
    store,
    ferrets,
    renewals,
    sendCalls,
    subsystem,
    /** Lets `looks` ticks of the catcher pass, each one settled before the next. */
    look: async (looks = 1): Promise<void> => {
      for (let at = 0; at < looks; at += 1) {
        await fake.clock.advance(TICK);
        for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
      }
    },
    /** The words typed into the ferret by the Warden. */
    told: async (): Promise<readonly string[]> =>
      (await conversation.sends(ferretId('f1'))).sends.map(send =>
        String((send as { message?: string }).message ?? ''),
      ),
    /** The ferret's Why line, as the status route says it. */
    why: async (): Promise<string | undefined> =>
      (await subsystem.status()).ladder?.find(row => row.ferret === 'f1')?.step,
    stop: () => disarm(),
  };
}
