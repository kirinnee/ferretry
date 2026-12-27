import { describe, it } from 'bun:test';
import type { TargetKind, TargetRef } from '@ferretry/kernel/contract';
import should from 'should';
import type { InputRaise } from '../../../../contract/index.ts';
import { FakeInputTarget } from '../../../../contract/testing/index.ts';
import { HeardActs, InputHoldsOverService } from '../../../../daemon/adapters/inputs/holds.ts';
import { PageTargetThroughHook, TerminalTargetThroughHook } from '../../../../daemon/adapters/inputs/targets.ts';
import type { InputTargetPort } from '../../../../daemon/lib/inputs/ports.ts';
import { padInputValue } from '../../../../daemon/lib/inputs/wire.ts';
import { LoginObserver } from '../../../../daemon/lib/inputs/login-observer.ts';
import { FACTS, inputRequestService, RAISE, SESSION } from '../../../unit/daemon/inputs/support.ts';
import {
  build as signInWorld,
  FERRET,
  flush,
  HOST,
  NAME,
  open,
  press,
  SECRET,
  step,
} from '../../../unit/daemon/sign-in-run/world.ts';

const DEV: TargetRef = { kind: 'terminal' as TargetKind, key: 'dev' };
const NOW = Date.parse('2026-10-30T12:00:00.000Z');
const noCards = { openSessions: () => [], pendingOn: () => undefined };

describe('InputHolds, as the act runner asks it', () => {
  it('I72 should refuse no read of a terminal or a page: nothing is quarantined, held or replay-locked, and keys are not refused either', () => {
    const holds = new InputHoldsOverService(noCards);

    for (const actor of ['ferret', 'warden', 'owner-tools', 'owner-viewer'] as const) {
      for (const op of ['read', 'wait', 'stream'] as const) should(holds.decide(DEV, op, actor)).equal('allow');
      should(holds.decide({ kind: 'page' as TargetKind, key: 'login' }, 'read', actor)).equal('allow');
      should(holds.decide({ kind: 'page' as TargetKind, key: 'login' }, 'picture', actor)).equal('allow');
    }
    should(holds.decide(DEV, 'keys', 'ferret')).equal('allow');
    should(holds.decide(DEV, 'type', 'owner-input')).equal('allow');
  });

  it('I32 should let a ferret type into a terminal whose pending card holds only codes, and refuse it any other card', async () => {
    const secret = inputRequestService();
    await secret.service.raise(SESSION, RAISE);
    // An OTP prompt that shows what is typed, so the code stays a code (a password prompt would make it a secret).
    const code = inputRequestService({
      facts: {
        ...FACTS,
        foreground: { ...FACTS.foreground, comm: 'ssh', argv: 'ssh bastion' },
        program: 'ssh',
        echo: 'on',
        promptLine: 'Verification code:',
      },
    });
    await code.service.raise(SESSION, { ...RAISE, prompt: 'The bastion wants the 2FA code', sensitivity: 'code' });
    const secretHolds = new InputHoldsOverService(secret.service);
    const codeHolds = new InputHoldsOverService(code.service);

    should(secretHolds.decide(DEV, 'keys', 'ferret')).deepEqual({ refused: 'input_pending' });
    should(secretHolds.decide(DEV, 'close', 'ferret')).deepEqual({ refused: 'input_pending' });
    should(secretHolds.decide(DEV, 'read', 'ferret')).equal('allow');
    should(secretHolds.decide(DEV, 'keys', 'owner-input')).equal('allow');
    should(codeHolds.decide(DEV, 'keys', 'ferret')).equal('allow');
    should(codeHolds.decide(DEV, 'close', 'ferret')).deepEqual({ refused: 'input_pending' });
  });
});

const PAGE: TargetRef = { kind: 'page' as TargetKind, key: 'page-1' };

describe('InputHolds under one sign-in as one request, on the real service and the real decision', () => {
  const ACTS = ['read', 'picture', 'script', 'stream', 'type'] as const;
  type World = ReturnType<typeof signInWorld>;
  type Run = Awaited<ReturnType<typeof open>>;
  const ends: Record<string, (w: World, run: Run) => Promise<void>> = {
    worked: async (_w, run) => await run.end('worked'),
    unclear: async (_w, run) => await run.end('unclear'),
    stopped: async (_w, run) => await run.end('stopped'),
    'the owner refuses': async w => {
      const [request] = await w.service.list(HOST, FERRET);
      await w.service.cancel(FERRET, request?.id as string, HOST);
    },
    'the 15 minutes run out': async w => {
      w.clock.ms += 31 * 60 * 1000;
      await w.service.sweep();
    },
  };

  for (const [name, end] of Object.entries(ends)) {
    it(`I110 should read freely before the first value, refuse every act after it, and answer the first call after the end: ${name}`, async () => {
      const w = signInWorld();
      const run = await open(w);
      for (const op of ['read', 'picture', 'stream'] as const)
        should(w.holds.decide(PAGE, op, 'ferret')).equal('allow', `before the first value: ${op}`);
      // As under any card, an act that writes (a script among them) is refused from the moment the card is up.
      for (const op of ['type', 'script'] as const)
        should(w.holds.decide(PAGE, op, 'ferret')).deepEqual({ refused: 'input_pending' });

      const pending = run.step(step('login'));
      await flush();
      await press(w, FERRET, run, { username: NAME, password: SECRET });
      await pending;
      for (const op of ACTS) should(w.holds.decide(PAGE, op, 'ferret')).deepEqual({ refused: 'input_pending' });
      should(w.holds.decide(PAGE, 'read', 'owner-viewer')).equal('allow', 'the owner viewer reads');
      should(w.holds.decide(PAGE, 'type', 'owner-input')).equal('allow', 'the owner types');

      await end(w, run);
      for (const op of ACTS) should(w.holds.decide(PAGE, op, 'ferret')).equal('allow', `after the end: ${op}`);
    });
  }
});

describe('InputHolds.observed, the acts the sign-in lock hears', () => {
  const observerAt = (): LoginObserver =>
    new LoginObserver({
      sink: { observeSignIn: async () => undefined },
      probe: { where: async () => undefined, shows: async () => undefined },
      now: () => NOW,
      sleep: async () => undefined,
    });

  it('I93 should void a page’s short lock for a ferret’s act on it after the raise, and for good for a script run before', () => {
    const observer = observerAt();
    const sessions: string[] = [];
    const acts = new HeardActs(observer, () => sessions);
    const holds = new InputHoldsOverService(noCards, acts);
    const steer = acts.view(observer);

    // A script before the ferret holds anything: no session to file it under, so the page itself is kept.
    holds.observed(PAGE, 'script', 'ferret');
    should(steer.pageSteer?.(SESSION, { id: 'page-1', host: 'accounts.example.test' }, NOW)).equal('scripted');
    should(steer.pageSteer?.(SESSION, { id: 'page-2', host: 'other.example.test' }, NOW)).be.undefined();

    // After the raise the session is known: an act on the card's page counts from then.
    sessions.push(SESSION);
    holds.observed({ ...PAGE, key: 'page-3' }, 'read', 'ferret');
    holds.observed({ ...PAGE, key: 'page-3' }, 'type', 'owner-tools');
    should(steer.pageSteer?.(SESSION, { id: 'page-3', host: 'accounts.example.test' }, NOW)).be.undefined();
    holds.observed({ ...PAGE, key: 'page-3' }, 'type', 'ferret');
    should(steer.pageSteer?.(SESSION, { id: 'page-3', host: 'accounts.example.test' }, NOW)).equal('acted');
  });
});

describe('the observer view, once a script has run on a page', () => {
  it('I100 should read every browser surface as steered for good, and a terminal as the observer itself does', () => {
    const observer = new LoginObserver({
      sink: { observeSignIn: async () => undefined },
      probe: { where: async () => undefined, shows: async () => undefined },
      now: () => NOW,
      sleep: async () => undefined,
    });
    const acts = new HeardActs(observer, () => []);
    const steer = acts.view(observer);
    should(steer.tainted?.(SESSION, 'browser', NOW)).equal(false);
    new InputHoldsOverService(noCards, acts).observed(
      { kind: 'page' as TargetKind, key: 'page-1' },
      'script',
      'ferret',
    );
    should(steer.tainted?.(SESSION, 'browser', NOW)).equal(true);
    should(steer.tainted?.(SESSION, 'terminal', NOW)).equal(false);
  });
});

describe('no lock after an answer, through the real input path (adapters, service and hold decider)', () => {
  const HOST = { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' } as const;

  it('should let the ferret read the terminal at once after an answered secret card', async () => {
    const adapter = new FakeInputTarget('terminal', 'dev');
    const target = new TerminalTargetThroughHook(() => adapter) as unknown as InputTargetPort;
    const { service, values } = inputRequestService({ target });
    const holds = new InputHoldsOverService(service);
    await service.raise(SESSION, RAISE);
    const [card] = await service.list(HOST);
    if (card === undefined) throw new Error('no card');
    should(card.lock).be.undefined();

    await service.deliver(
      SESSION,
      card.id,
      {
        deliveryId: crypto.randomUUID(),
        observedDigest: card.observedDigest as string,
        padded: padInputValue('fake-hunter2-UNIQUE'),
        submit: true,
      },
      HOST,
    );

    should(adapter.live.writes()).equal(1);
    for (const actor of ['ferret', 'owner-tools', 'owner-viewer'] as const)
      should(holds.decide(DEV, 'read', actor)).equal('allow');
    should(holds.decide(DEV, 'wait', 'ferret')).equal('allow');
    // The read is not refused, and the value is masked in it: masking, not a hidden surface, keeps it from the ferret.
    should(values.scrub(SESSION, 'echo fake-hunter2-UNIQUE')).not.containEql('fake-hunter2-UNIQUE');
  });

  it('should let the ferret read, script and picture the page at once after an answered password card', async () => {
    const adapter = new FakeInputTarget('page', 'page-1');
    const target = new PageTargetThroughHook(() => adapter) as unknown as InputTargetPort;
    const { service } = inputRequestService({ target });
    const holds = new InputHoldsOverService(service);
    await service.raise(SESSION, {
      target: { kind: 'page', key: 'page-1' },
      prompt: 'the password',
      submit: 'owner-default',
      fields: [{ id: 'value', sensitivity: 'secret', element: { kind: 'ref', ref: 'e3' } }],
    } as InputRaise);
    const [card] = await service.list(HOST);
    if (card === undefined) throw new Error('no card');
    should(card.lock).be.undefined();

    await service.deliver(
      SESSION,
      card.id,
      {
        deliveryId: crypto.randomUUID(),
        observedDigest: card.observedDigest as string,
        fields: [{ field: 'value', padded: padInputValue('fake-hunter2-UNIQUE') }],
        submit: true,
      } as never,
      HOST,
    );

    should(adapter.live.writes()).equal(1);
    for (const act of ['read', 'script', 'picture'] as const) should(holds.decide(PAGE, act, 'ferret')).equal('allow');
  });
});
