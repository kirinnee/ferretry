/**
 * ACCESS'S PASSKEY PROVISION, end to end against a REAL document: the handler the shell's client consults, the two
 * gates it raises, the two dialogs it mounts, and the ceremony over Access's own client by route key.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { PairedDaemon, PasskeyNeed, PasskeyPorts } from '@ferretry/app';
import { STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { CODE_PUBLICATION_REFUSAL } from '../../../../registry/contract/wire/shared-registry-owner.ts';
import { currentInlineUnlock } from '../../../app/lib/inline-passkey-offer.ts';
import { holdPasskeySkips } from '../../../app/lib/passkey-skipped.ts';
import { StepUpGate } from '../../../app/lib/step-up-gate.ts';
import { daemonConnection, toBase64Url } from '../../../app/shell-grants.ts';
import { accessPasskey, PASSKEY_UNREACHABLE, passkeyNeed } from '../../../app/step-up-shell.tsx';
import { interact, mount, must } from '../../support/app/dom.ts';
import { DaemonClient } from '../../../../../app/src/client/daemon-client.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from '../../../../../app/tests/unit/client/fixtures.ts';
import { deviceStanding } from '@ferretry/core-gate/contract/testing';
import { owner, testArrival } from '@ferretry/kernel/testing';
import type { CallContext } from '@ferretry/kernel/contract';
import { AccountDirectory, LoginStoreLock } from '../../../../accounts/tests/unit/daemon/lib.ts';
import {
  CLOCK,
  FakeSecretCipher,
  MemoryLoginIndex,
  MemorySecretDocuments,
} from '../../../../accounts/tests/unit/daemon/support.ts';
import { AccountImports } from '../../../../accounts/daemon/lib/import/stages.ts';
import { importRoutes } from '../../../../accounts/daemon/routes/imports.ts';

const INSTANT = '2026-10-13T10:00:00.000Z';
const CHALLENGE = toBase64Url(new Uint8Array(32).fill(5));
const buffer = (...values: number[]) => Uint8Array.from(values).buffer as ArrayBuffer;

const paired = (daemon: string, machine: string, address: string, pairedAt = 1): PairedDaemon => ({
  daemon,
  machine,
  deviceId: `device-${daemon}`,
  address,
  carriers: [],
  pairedAt,
  lastSelectedAt: pairedAt,
});

const ONE = paired('d1', 'dev-box', 'http://127.0.0.1:40245');
const TWO = paired('d2', 'dev-box', 'http://127.0.0.1:40246', 2);
const STUDIO = paired('d3', 'studio', 'https://studio.example', 3);

/** Access's client on one daemon, answering the passkey routes; it records each route key it was asked. */
function accessClient(routes: string[], options: unknown[]): Pick<PluginClient, 'call' | 'subscribe'> {
  return {
    call: async <Answer,>(route: string, init?: { body?: unknown }): Promise<Answer> => {
      routes.push(route);
      if (route === 'POST /v1/step-up/options') options.push(init?.body);
      if (route === 'POST /v1/step-up/options' || route === 'POST /v1/unlock/options')
        return {
          challenge: CHALLENGE,
          rpId: 'app.example',
          allowCredentials: [{ type: 'public-key', id: toBase64Url(Uint8Array.of(0xaa, 0xbb)) }],
          timeout: 60_000,
        } as Answer;
      if (route === 'POST /v1/step-up') return { expiresAt: INSTANT } as Answer;
      if (route === 'POST /v1/unlock') return { unlockedUntil: INSTANT } as Answer;
      throw Object.assign(new Error('The daemon answered 404.'), { status: 404, code: 'not_found' });
    },
    subscribe: () => () => {},
  };
}

function harness(
  daemons: readonly PairedDaemon[] = [ONE, TWO, STUDIO],
  reachable = true,
  test?: { readonly skips: (daemon: string) => boolean },
) {
  const routes: string[] = [];
  const options: unknown[] = [];
  let sheets = 0;
  const snapshot = { daemons, selected: daemons[0]?.daemon ?? null };
  const ports: PasskeyPorts = {
    client: () => (reachable ? (accessClient(routes, options) as never) : undefined),
    daemons: { snapshot: () => snapshot, subscribe: () => () => {} },
    origin: 'https://app.example',
    ...(test === undefined ? {} : { testMachines: { ...test, subscribe: () => () => {} } }),
    credentials: {
      create: async () => null,
      get: async () => {
        sheets += 1;
        return {
          type: 'public-key',
          rawId: buffer(0xaa, 0xbb),
          response: { clientDataJSON: buffer(0x7b, 0x7d), authenticatorData: buffer(1, 2, 3), signature: buffer(4, 5) },
        } as unknown as Credential;
      },
    },
  };
  const provision = accessPasskey(ports);
  return { provision, routes, options, sheets: () => sheets };
}

const STEP_UP: PasskeyNeed = { kind: 'step-up', act: 'open a terminal' };
const UNLOCK: PasskeyNeed = { kind: 'unlock' };

const dialogs = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-step-up-dialog]')];
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

// Bun has no WebAuthn, and the ceremony asks the global whether this browser does.
const hadPublicKeyCredential = 'PublicKeyCredential' in globalThis;
beforeEach(() => {
  Object.defineProperty(globalThis, 'PublicKeyCredential', { value: class {}, configurable: true, writable: true });
});
afterEach(() => {
  if (!hadPublicKeyCredential) Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
});

describe('reading a refusal', () => {
  it('G105 should read the unlock from a 401 with its code, and nothing else as one', () => {
    expect(passkeyNeed({ status: 401, body: { error: 'x', code: 'unlock_required' } })).toEqual({ kind: 'unlock' });
    expect(passkeyNeed({ status: 401, body: { error: 'x', code: 'unauthenticated' } })).toBeUndefined();
    expect(passkeyNeed({ status: 403, body: { error: 'x', code: 'unlock_required' } })).toBeUndefined();
  });

  it('G105 should read a named step-up demand as the act it names, and keep its id for the gate', () => {
    const need = passkeyNeed({
      status: 403,
      body: {
        error: 'Confirm with a passkey.',
        code: 'grant_step_up_required',
        demand: { capability: 'terminal', axis: 'use' },
      },
    });
    expect(need?.kind).toBe('step-up');
    expect(need?.kind === 'step-up' ? need.act : undefined).toBeString();
    const named = passkeyNeed({
      status: 403,
      body: {
        error: 'Confirm with a passkey.',
        code: 'grant_step_up_required',
        demand: { capability: 'pairing', axis: 'configure', act: 'widen-device' },
      },
    });
    expect(named?.kind === 'step-up' ? named.actId : undefined).toBe('widen-device');
  });

  it('G105 should still ask for a step-up whose demand does not parse, saying "this change"', () => {
    expect(passkeyNeed({ status: 403, body: { code: 'grant_step_up_required' } })).toEqual({ kind: 'step-up' });
  });

  it('G108 should raise no prompt for not-granted, undetermined or any other refusal', () => {
    for (const code of ['grant_forbidden', 'grant_undetermined', 'grant_device_withheld', 'not_found'])
      expect(passkeyNeed({ status: 403, body: { error: 'x', code } })).toBeUndefined();
    expect(passkeyNeed({ status: 403, body: 'not json' })).toBeUndefined();
    expect(passkeyNeed({ status: 500, body: { code: 'grant_step_up_required' } })).toBeUndefined();
  });
});

describe('G95 the prompt comes from the machine on screen', () => {
  it('G95 should hold a background request for a machine off screen, and ask once it comes on screen', async () => {
    const { provision } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      await interact(() => provision.handler.focus('d3'));
      let settled: boolean | undefined;
      await interact(
        () =>
          void provision.handler.confirm(ONE, STEP_UP, 'background').then(answer => {
            settled = answer;
          }),
      );
      await settle();
      expect(dialogs(view.container)).toHaveLength(0);
      expect(settled).toBeUndefined();
      await interact(() => provision.handler.focus('d1'));
      expect(dialogs(view.container)).toHaveLength(1);
      await interact(() =>
        must(view.container.querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'confirm').click(),
      );
      await settle();
      expect(settled).toBe(true);
      expect(dialogs(view.container)).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it('G95 should ask at once for anything a person pressed, wherever its machine is', async () => {
    const { provision } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      await interact(() => provision.handler.focus('d3'));
      await interact(() => void provision.handler.confirm(ONE, STEP_UP, 'explicit'));
      await settle();
      expect(dialogs(view.container)).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('a step-up prompt closes by itself when the request waiting on it is aborted by its caller', async () => {
    const { provision } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      const caller = new AbortController();
      let settled: boolean | undefined;
      await interact(
        () =>
          void provision.handler.confirm(ONE, STEP_UP, 'explicit', caller.signal).then(answer => {
            settled = answer;
          }),
      );
      expect(dialogs(view.container)).toHaveLength(1);
      await interact(() => caller.abort());
      await settle();
      expect(dialogs(view.container)).toHaveLength(0);
      expect(settled).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it('an unlock wait is NOT given up with its caller: the machine stays in the list of locked machines', async () => {
    const { provision } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      const caller = new AbortController();
      await interact(() => provision.handler.focus('d3'));
      await interact(() => void provision.handler.confirm(ONE, UNLOCK, 'background', caller.signal));
      expect(provision.handler.locked()).toEqual(['d1']);
      await interact(() => caller.abort());
      await settle();
      expect(provision.handler.locked()).toEqual(['d1']);
    } finally {
      await view.unmount();
    }
  });

  it('G95 should tell same-named machines on one host apart in the prompt, without the loopback address', async () => {
    const { provision } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      await interact(() => void provision.handler.confirm(TWO, STEP_UP, 'explicit'));
      await settle();
      const text = must(dialogs(view.container)[0], 'the prompt').textContent ?? '';
      expect(text).toContain('dev-box (2)');
      expect(text).not.toContain('dev-box (1)');
      expect(text).not.toContain('127.0.0.1');
    } finally {
      await view.unmount();
    }
  });

  it('G95 should name a machine with a name of its own by that name alone', async () => {
    const { provision } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      await interact(() => void provision.handler.confirm(STUDIO, STEP_UP, 'explicit'));
      await settle();
      const text = must(dialogs(view.container)[0], 'the prompt').textContent ?? '';
      expect(text).toContain('studio');
      expect(text).not.toContain('studio.example');
    } finally {
      await view.unmount();
    }
  });
});

describe('G105 one prompt, one ceremony', () => {
  it.each(['confirm', 'ask'] as const)(
    "carries Registry's contract code-publication refusal through %s to Access options",
    async mode => {
      const preview = `pcp_${'a'.repeat(24)}` as const;
      const refusal = {
        status: CODE_PUBLICATION_REFUSAL.status,
        body: {
          ...CODE_PUBLICATION_REFUSAL.body,
          demand: { ...CODE_PUBLICATION_REFUSAL.body.demand, subject: preview },
        },
      };
      const need = passkeyNeed(refusal);
      if (need?.kind !== 'step-up') throw new Error('Expected the shared passkey need');
      expect(need).toMatchObject({ actId: 'publish-code', subject: preview });
      const { provision, options } = harness();
      const view = await mount(<provision.Prompts />);
      try {
        let confirmed: boolean | undefined;
        await interact(
          () =>
            void (
              mode === 'confirm'
                ? provision.handler.confirm(ONE, need, 'explicit')
                : provision.handler.ask(ONE, { act: need.act, actId: need.actId, subject: need.subject })
            ).then(value => {
              confirmed = value;
            }),
        );
        await settle();
        const button = view.container.querySelector<HTMLButtonElement>('[data-step-up-confirm]');
        if (button !== null) {
          await interact(() => button.click());
          await settle();
        }
        expect(confirmed).toBe(true);
        expect(options).toEqual([{ origin: 'https://app.example', act: 'publish-code', subject: preview }]);
        expect(
          await provision.handler.ask(ONE, { actId: 'publish-code', subject: 'srs_0123456789abcdef01234567' }),
        ).toBe(false);
        expect(options).toHaveLength(1);
      } finally {
        await view.unmount();
      }
    },
  );
  for (const [actId, act, subject] of [
    ['reveal-value', STEP_UP_ACTS.revealValue, 'rv_0123456789abcdef01234567'],
    ['export-accounts', STEP_UP_ACTS.exportAccounts, `ax_${'a'.repeat(64)}_${'b'.repeat(24)}`],
    ['copy-accounts', STEP_UP_ACTS.copyAccounts, `cpa_${'0123456789abcdef'.repeat(4)}`],
  ] as const)
    it(`carries a ${actId} demand through the real gate and ceremony with its exact subject`, async () => {
      const required = spyOn(StepUpGate.prototype, 'require');
      const { provision, options } = harness();
      const view = await mount(<provision.Prompts />);
      try {
        const need = passkeyNeed({
          status: 403,
          body: {
            code: 'grant_step_up_required',
            error: 'Confirm this disclosure.',
            demand: { capability: 'fleet', axis: 'configure', act: actId, subject },
          },
        });
        expect(need).toMatchObject({ kind: 'step-up', actId, subject });
        let confirmed: boolean | undefined;
        await interact(
          () =>
            void provision.handler.confirm(ONE, must(need, 'the reveal demand'), 'explicit').then(answer => {
              confirmed = answer;
            }),
        );
        await settle();
        expect(required.mock.calls).toHaveLength(1);
        expect(required.mock.calls[0]?.slice(3)).toEqual([act, subject]);
        expect(dialogs(view.container)).toHaveLength(1);
        await interact(() =>
          must(view.container.querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'confirm').click(),
        );
        await settle();
        expect(confirmed).toBe(true);
        expect(options).toEqual([{ origin: 'https://app.example', act: actId, subject }]);
      } finally {
        required.mockRestore();
        await view.unmount();
      }
    });

  it('accepts subjects only for their named act in both refused requests and explicit asks', async () => {
    const { provision, options } = harness();
    for (const [actId, subject] of [
      ['reveal-value', 'st_0123456789abcdef01234567'],
      ['reveal-value', 'rv_bad'],
      ['reveal-value', `ax_${'a'.repeat(64)}_${'b'.repeat(24)}`],
      ['export-accounts', 'rv_0123456789abcdef01234567'],
      ['export-accounts', 'ax_bad'],
      ['copy-accounts', `imp_${'0123456789abcdef'.repeat(4)}`],
      ['import-accounts', `cpa_${'0123456789abcdef'.repeat(4)}`],
      ['add-2fa-key', 'rv_0123456789abcdef01234567'],
      ['approve-sign-in-rule', 'prs_0123456789abcdef01234567'],
      ['show-terminals', 'rv_0123456789abcdef01234567'],
    ]) {
      expect(await provision.handler.confirm(ONE, { kind: 'step-up', actId, subject }, 'explicit')).toBe(false);
      expect(await provision.handler.ask(ONE, { actId, subject })).toBe(false);
    }
    expect(options).toEqual([]);
  });

  it('should complete a real import refusal through the shell prompt and the client retry with its bound summary', async () => {
    const { provision, options, routes, sheets } = harness([ONE]);
    const directory = new AccountDirectory(
      new MemoryLoginIndex(),
      new MemorySecretDocuments(),
      new FakeSecretCipher(),
      CLOCK,
      { lock: new LoginStoreLock() },
    );
    const imports = new AccountImports({ directory, clock: { now: () => 1 }, schedule: () => () => {} });
    const preview = await imports.stage(
      'Title,Url,Username,Password,OTPAuth,Favorite\nMail,mail.example,u,pw-long-enough,JBSWY3DPEHPK3PXP,0',
    );
    const commit = importRoutes(imports)['POST /v1/accounts/imports/:id/commit'];
    const entries = [...CORE, surface('accounts', { routes: ['POST /v1/accounts/imports/:id/commit'] })];
    let attempts = 0;
    const transport = new FakeTransport(async request => {
      if (request.path === '/v1/plugins') return json(inventoryOf(entries));
      if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
      attempts += 1;
      const bound = (options.at(-1) as { subject?: string } | undefined)?.subject;
      const call = {
        ...deviceStanding('phone-1'),
        governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) },
        claimFreshStepUp: (act: unknown, subject: unknown) =>
          routes.includes('POST /v1/step-up') && act === 'import-accounts' && subject === bound,
        params: new Map([['id', preview.id]]),
        request: {
          method: 'POST',
          path: request.path,
          headers: new Map(),
          query: new Map(),
          arrival: testArrival(owner()),
          text: async () => JSON.stringify(request.body),
        },
      } as unknown as CallContext;
      const response = await commit(call);
      return json(JSON.parse(String(response.body)), response.status);
    });
    const client = new DaemonClient({
      transport,
      surfaces: entries,
      passkey: { daemon: ONE, handler: provision.handler },
    });
    const view = await mount(<provision.Prompts />);
    try {
      await client.start();
      let result: unknown;
      await interact(
        () =>
          void client
            .forPackage('accounts')
            .call('POST /v1/accounts/imports/:id/commit', {
              params: { id: preview.id },
              body: { items: [{ row: 0 }], seeds: true },
            })
            .then(answer => {
              result = answer;
            }),
      );
      await settle();
      expect(attempts).toBe(1);
      expect((await directory.list()).accounts).toHaveLength(0);
      expect(must(dialogs(view.container)[0], 'the import prompt').textContent).toContain(
        'Save 1 login, includes 1 code seed',
      );
      await interact(() =>
        must(view.container.querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'confirm').click(),
      );
      await settle();
      expect(attempts).toBe(2);
      expect(sheets()).toBe(1);
      expect(options).toMatchObject([
        { act: 'import-accounts', subject: expect.stringMatching(/^imp_[0-9a-f]{64}$/u) },
      ]);
      expect(result).toMatchObject({ created: ['MAIL'], seeds: 1 });
      expect((await directory.list()).accounts).toHaveLength(1);
    } finally {
      client.stop();
      imports.clear();
      await view.unmount();
    }
  });

  it('should validate every bound act with its own shared subject schema', async () => {
    const { provision } = harness([ONE]);
    expect(
      await provision.handler.ask(ONE, { actId: 'approve-sign-in-rule', subject: 'st_0123456789abcdef01234567' }),
    ).toBe(false);
    expect(
      await provision.handler.confirm(
        ONE,
        { kind: 'step-up', actId: 'import-accounts', subject: 'srs_0123456789abcdef01234567' },
        'explicit',
      ),
    ).toBe(false);
    expect(
      await provision.handler.confirm(
        ONE,
        { kind: 'step-up', actId: 'unknown', subject: `imp_${'0123456789abcdef'.repeat(4)}` },
        'explicit',
      ),
    ).toBe(false);
  });
  it('carries the staged subject from a login refusal into its passkey challenge request', async () => {
    const { provision, options } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      const need = passkeyNeed({
        status: 403,
        body: {
          code: 'grant_step_up_required',
          error: 'Confirm this login.',
          demand: { capability: 'fleet', axis: 'configure', act: 'loosen-config', subject: 'staged-a' },
        },
      });
      expect(need).toMatchObject({ kind: 'step-up', actId: 'loosen-config', subject: 'staged-a' });
      let confirmed: boolean | undefined;
      await interact(
        () =>
          void provision.handler.confirm(ONE, need!, 'explicit').then(answer => {
            confirmed = answer;
          }),
      );
      await settle();
      await interact(() =>
        must(view.container.querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'confirm').click(),
      );
      await settle();
      expect(confirmed).toBe(true);
      expect(options).toEqual([{ origin: 'https://app.example', act: 'loosen-config', subject: 'staged-a' }]);
    } finally {
      await view.unmount();
    }
  });

  it('G105 should share ONE prompt and ONE ceremony between every request waiting on a machine', async () => {
    const { provision, routes, sheets } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      const answers: boolean[] = [];
      await interact(
        () => void provision.handler.confirm(ONE, STEP_UP, 'explicit').then(answer => answers.push(answer)),
      );
      await interact(
        () =>
          void provision.handler
            .confirm(ONE, { kind: 'step-up', act: 'add or manage a paired device' }, 'explicit')
            .then(answer => answers.push(answer)),
      );
      await settle();
      expect(dialogs(view.container)).toHaveLength(1);
      await interact(() =>
        must(view.container.querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'confirm').click(),
      );
      await settle();
      expect(answers).toEqual([true, true]);
      expect(sheets()).toBe(1);
      expect(routes.filter(route => route.startsWith('POST /v1/step-up'))).toEqual([
        'POST /v1/step-up/options',
        'POST /v1/step-up',
      ]);
    } finally {
      await view.unmount();
    }
  });

  it('G105 should answer false for a dismissed prompt, running no ceremony', async () => {
    const { provision, routes } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      let settled: boolean | undefined;
      await interact(
        () =>
          void provision.handler.confirm(ONE, STEP_UP, 'explicit').then(answer => {
            settled = answer;
          }),
      );
      await settle();
      const cancel = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(
        button => button.textContent === 'Cancel',
      );
      await interact(() => must(cancel, 'cancel').click());
      await settle();
      expect(settled).toBe(false);
      expect(routes.filter(route => route.includes('step-up'))).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it('G105 should raise the unlock in its own prompt, list the machine as locked, and run the unlock routes', async () => {
    const { provision, routes } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      await interact(() => void provision.handler.confirm(ONE, UNLOCK, 'explicit'));
      await settle();
      expect(provision.handler.locked()).toEqual(['d1']);
      const dialog = must(dialogs(view.container)[0], 'the unlock prompt');
      expect(dialog.querySelector('h2')?.textContent).toBe('Unlock');
      await interact(() => must(dialog.querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'unlock').click());
      await settle();
      expect(provision.handler.locked()).toEqual([]);
      expect(routes.filter(route => route.startsWith('POST /v1/unlock'))).toEqual([
        'POST /v1/unlock/options',
        'POST /v1/unlock',
      ]);
    } finally {
      await view.unmount();
    }
  });

  it('G105 should say plainly that a machine it cannot reach cannot be confirmed, and leave the prompt open', async () => {
    const { provision } = harness([ONE], false);
    const view = await mount(<provision.Prompts />);
    try {
      await interact(() => void provision.handler.confirm(ONE, STEP_UP, 'explicit'));
      await settle();
      await interact(() =>
        must(view.container.querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'confirm').click(),
      );
      await settle();
      expect(view.container.querySelector('[data-step-up-failure]')?.textContent).toBe(PASSKEY_UNREACHABLE);
    } finally {
      await view.unmount();
    }
  });

  it('O12 S4 should say an import’s refusal starts the minute, and never promise that the next change asks again', async () => {
    const { provision } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      // The daemon's own refusal of an import without a fresh proof (`openLooseningAct`), read as the shell reads it.
      const need = must(
        passkeyNeed({
          status: 403,
          body: {
            error: 'to import from this device, confirm with a passkey',
            code: 'grant_step_up_required',
            demand: { capability: 'fleet', axis: 'configure', act: 'loosen-config' },
          },
        }),
        'the passkey need',
      );
      await interact(() => void provision.handler.confirm(ONE, need, 'explicit'));
      await settle();
      const scope = must(view.container.querySelector('[data-step-up-scope]'), 'the scope note').textContent ?? '';
      // An ordinary change: its passkey starts the minute, so the sentence never promises that the next change asks again.
      expect(scope).toContain('except what always asks');
      expect(scope).not.toContain('asks for your passkey again');
      expect(scope).not.toContain('covers changes on this machine');
    } finally {
      await view.unmount();
    }
  });
});

describe('asking before a press', () => {
  it('should ask the same one prompt for an unbound ask', async () => {
    const { provision } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      await interact(() => void provision.handler.ask(ONE, { act: 'change the settings for pairing' }));
      await settle();
      expect(dialogs(view.container)).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('a machine that asks no passkey answers a held change’s ask with yes, with no prompt and no ceremony', async () => {
    const { provision, routes, sheets } = harness([ONE], true, { skips: daemon => daemon === ONE.daemon });
    const view = await mount(<provision.Prompts />);
    try {
      expect(await provision.handler.ask(ONE, { actId: 'loosen-config', act: 'put the change into effect' })).toBe(
        true,
      );
      await settle();
      expect(dialogs(view.container)).toHaveLength(0);
      expect(routes).toEqual([]);
      expect(sheets()).toBe(0);
    } finally {
      await view.unmount();
      holdPasskeySkips(undefined);
    }
  });

  it('should refuse a bound ask it cannot stamp rather than ask it unbound', async () => {
    const { provision } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      expect(await provision.handler.ask(ONE, { actId: 'not-an-act' })).toBe(false);
      expect(await provision.handler.ask(ONE, { subject: 'srs_0123456789abcdef01234567' })).toBe(false);
      expect(await provision.handler.ask(ONE, { actId: 'approve-sign-in-rule', subject: 'nope' })).toBe(false);
      await settle();
      expect(dialogs(view.container)).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it('should show a bound ask’s structured words, and stamp the ceremony for that act and stage', async () => {
    const { provision, routes } = harness();
    const view = await mount(<provision.Prompts />);
    try {
      await interact(
        () =>
          void provision.handler.ask(ONE, {
            actId: 'approve-sign-in-rule',
            subject: 'srs_0123456789abcdef01234567',
            act: 'approve a standing sign-in rule',
            words: {
              does: 'Signs in to example.com for you.',
              rows: [{ label: 'Site', value: 'example.com' }],
              warnings: [],
            },
          }),
      );
      await settle();
      expect(must(dialogs(view.container)[0], 'the prompt').textContent).toContain('example.com');
      await interact(() =>
        must(view.container.querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'confirm').click(),
      );
      await settle();
      expect(routes).toContain('POST /v1/step-up/options');
    } finally {
      await view.unmount();
    }
  });
});

describe('G100 the browser holds no replayable value', () => {
  it('G100 should keep nothing and log nothing of a ceremony: no challenge on the page, no console line', async () => {
    const { provision } = harness();
    const said: unknown[] = [];
    const original = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
    };
    for (const name of Object.keys(original) as (keyof typeof original)[])
      console[name] = (...args: unknown[]) => said.push(args);
    const view = await mount(<provision.Prompts />);
    try {
      await interact(() => void provision.handler.confirm(ONE, STEP_UP, 'explicit'));
      await settle();
      await interact(() =>
        must(view.container.querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'confirm').click(),
      );
      await settle();
      expect(said).toEqual([]);
      expect(document.documentElement.outerHTML).not.toContain(CHALLENGE);
      // The provision is handed no storage at all: there is nowhere a proof could be kept.
      expect(Object.keys(provision).sort()).toEqual(['Prompts', 'handler']);
    } finally {
      Object.assign(console, original);
      await view.unmount();
    }
  });
});

describe('the unlock a card runs after "Passkey added" (S-11)', () => {
  it('should run the unlock ceremony through the unlock gate, answering the request waiting on that machine, with no prompt', async () => {
    const { provision, routes } = harness([ONE]);
    const inline = currentInlineUnlock();
    expect(inline).toBeDefined();
    const screen = await mount(<provision.Prompts />);
    try {
      const waiting = provision.handler.confirm(ONE, UNLOCK, 'unasked');
      await settle();
      expect(dialogs(screen.container)).toHaveLength(0);
      const connection = daemonConnection({ daemonId: 'd1', baseUrl: ONE.address, deviceId: ONE.deviceId });
      expect(await inline?.run(connection)).toBeUndefined();
      expect(await waiting).toBe(true);
      expect(routes).toContain('POST /v1/unlock');
      expect(dialogs(screen.container)).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('should say an unlock is needed when the machine cannot say whether it asks (the unlock is harmless)', async () => {
    harness([ONE]);
    const connection = daemonConnection({ daemonId: 'd1', baseUrl: ONE.address, deviceId: ONE.deviceId });
    expect(await currentInlineUnlock()?.needed(connection)).toBe(true);
  });
});

describe('the second passkey prompt of a machine copy keeps the copy panel’s promise', () => {
  const SOURCE = 'fy_daemon_ugA_1THY953Ix0HUK3vboYhWTP3kEydUdRzKhtApzJs';
  const OTHER = 'fy_daemon_PGtnqHUA66rIyomwG4Ua75f6WJlQB6zkAgVMBoVlEaI';
  const subject = `imp_${'e'.repeat(64)}`;
  const refusal = (from: string) => ({
    status: 403,
    body: {
      error: 'Confirm with a passkey.',
      code: 'grant_step_up_required',
      demand: {
        capability: 'secrets',
        axis: 'configure',
        act: 'import-accounts',
        subject,
        summary: `Save 1 account copied from ${from}, without 2FA codes`,
      },
    },
  });
  const sheetFor = async (daemons: readonly PairedDaemon[], from: string): Promise<string> => {
    const { provision } = harness(daemons);
    const view = await mount(<provision.Prompts />);
    try {
      const need = passkeyNeed(refusal(from));
      if (need === undefined) throw new Error('Expected a passkey need');
      await interact(() => void provision.handler.confirm(STUDIO, need, 'explicit'));
      await settle();
      return must(dialogs(view.container)[0], 'the prompt').textContent ?? '';
    } finally {
      await view.unmount();
    }
  };

  it('draws the id the copy panel tells the person to compare, through the shell’s own wiring', async () => {
    // The copy panel (vault, copy-words.ts PROMPT_SHOWS_THIS) tells the person, at press 2:
    //   "The passkey prompt on studio shows this fingerprint for this machine: <id of the machine the copy is from>"
    // and the vault test copy-panel-review2.test.tsx pins that exact sentence on the panel's side. This is its other side:
    // the id the panel names is in the line this sheet draws. (Access may not import the vault's app half, so the sentence is
    // kept here as a literal.)
    const promise = `The passkey prompt on studio shows this fingerprint for this machine: ${SOURCE}`;
    const sheet = await sheetFor([paired(SOURCE, 'Alpha', 'https://alpha.example'), STUDIO], SOURCE);
    // The id the panel names is in the line the sheet draws.
    expect(sheet).toContain(promise.split(': ').pop() ?? 'no id');
    expect(sheet).toContain(`copied from Alpha (${SOURCE})`);
  });

  it('keeps the id alone for a machine this device does not list', async () => {
    const sheet = await sheetFor([STUDIO], SOURCE);
    expect(sheet).toContain(`copied from ${SOURCE},`);
  });

  it('a name that holds another machine’s id does not hide the real id', async () => {
    const sheet = await sheetFor(
      [
        paired(SOURCE, `Nasty ${OTHER}`, 'https://alpha.example'),
        paired(OTHER, 'Beta', 'https://beta.example'),
        STUDIO,
      ],
      SOURCE,
    );
    expect(sheet).toContain(`copied from Nasty ${OTHER} (${SOURCE})`);
  });
});
