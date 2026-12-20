import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { askQuestion, wardenAsks } from '../support/asks.ts';
import { credential, runtime, tool } from '../support/pack.ts';

type FerretCausesRead = Parameters<FakeFerrets['setCauses']>[1];
type CauseActor = Extract<FerretCausesRead, { kind: 'read' }>['causes'][number]['actor'];

const NOW = Date.parse('2026-11-07T12:00:00.000Z');
const at = instantFromEpochMs(NOW - 60_000);
const launch = { act: 'start' as const, bootId: 'boot-1', at, actor: { kind: 'owner' as const } };

function world(options: { held?: boolean; budget?: 'over' | 'unreadable'; evidence?: FerretCausesRead } = {}) {
  const fake = fakeKernel({ config: wardenConfig(), start: new Date(NOW).toISOString() });
  const ferrets = new FakeFerrets();
  ferrets.setBootId('boot-2');
  ferrets.add({
    id: ferretId('dead'),
    mode: 'auto',
    runtime: 'work-wrapper',
    state: 'stopped',
    stateAt: at,
    cause: { kind: 'terminal_gone' },
  });
  ferrets.setCauses(ferretId('dead'), options.evidence ?? { kind: 'read', causes: [launch] });
  const conversation = fakeConversation();
  const { store, asks } = wardenAsks();
  const mount = () =>
    createWardenSubsystem({
      kernel: fake.kernel,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => undefined,
      accounts: () => ({ ownerHold: () => options.held === true }),
      runtimes: () =>
        ({
          autoResume: async () => true,
          catalog: async () => [runtime('work')],
          tools: async () => [tool('claude', true)],
          resolve: async () => ({ ok: true }),
        }) as unknown as RuntimesApi,
      logins: () => ({
        list: async () => {
          if (options.budget === 'unreadable') throw new Error('unreadable budget');
          return {
            logins: [credential('work-login', options.budget === 'over' ? { budget: { level: 'over_hard' } } : {})],
          };
        },
      }),
    });
  return { ...fake, ferrets, asks, store, conversation, mount };
}

describe('reboot revival through the Warden subsystem', () => {
  test('should revive only a proven prior live launch and never double revive on another daemon restart', async () => {
    const w = world();
    await w.mount().run(false);
    await w.mount().run(false);
    expect(w.ferrets.resumes.map(row => row.ferret)).toEqual([ferretId('dead')]);
    expect(w.ferrets.resumes[0]?.message).toContain('the machine restarted');
  });

  for (const actor of [
    { kind: 'owner' },
    { kind: 'ferret', id: ferretId('lead') },
    { kind: 'ferret', id: ferretId('dead') },
  ] satisfies CauseActor[])
    test(`should preserve a last stop by ${JSON.stringify(actor)}`, async () => {
      const w = world({ evidence: { kind: 'read', causes: [launch, { ...launch, act: 'stop', actor }] } });
      await w.mount().run(false);
      expect(w.ferrets.resumes).toEqual([]);
    });

  for (const evidence of [
    { kind: 'absent' },
    { kind: 'unavailable' },
    { kind: 'damaged', causes: [launch], unreadable: 1 },
  ] satisfies FerretCausesRead[])
    test(`should refuse ${evidence.kind} evidence through FerretsApi`, async () => {
      const w = world({ evidence });
      await w.mount().run(false);
      expect(w.ferrets.resumes).toEqual([]);
    });

  for (const budget of ['over', 'unreadable'] as const)
    test(`should refuse a ${budget} spend cap before starting anything`, async () => {
      const w = world({ budget });
      await w.mount().run(false);
      expect(w.ferrets.resumes).toEqual([]);
    });

  test('should refuse while a person holds the ferret', async () => {
    const w = world({ held: true });
    await w.mount().run(false);
    expect(w.ferrets.resumes).toEqual([]);
  });

  for (const kind of ['question', 'proposal'] as const)
    test(`should preserve an open ${kind} on the stopped ferret`, async () => {
      const w = world();
      if (kind === 'question') await askQuestion(w.store, 'dead');
      else
        await w.asks.raise(
          {
            kind: 'permission',
            title: 'Move it?',
            why: 'an open move proposal',
            about: { kind: 'ferret', ref: 'dead' },
            raisedBy: 'daemon',
          },
          { requestId: 'move-pending' },
        );
      await w.mount().run(false);
      expect(w.ferrets.resumes).toEqual([]);
      const open = await w.asks.find({ in: 'ferret:dead', state: ['open'] });
      expect(open.rows.some(row => row.type === (kind === 'question' ? 'yesno' : 'permission'))).toBe(true);
    });
});
