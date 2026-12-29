/**
 * Accounts' request kind on a machine whose AGENDA IS OFF (the owner's own setup): the ask list is Agenda's route and is never sent,
 * so the phone approvals and device codes, which no count of the machine holds, are read from Accounts' own routes.
 */
import { describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { DeviceCodeSchema, PhoneApprovalSchema } from '../../../contract/routes/index.ts';
import { signInRequestKind } from '../../../app/features/sign-in-approval/request-kind.tsx';

const AT = '2026-10-31T10:00:00.000Z';
const LATER = '2099-10-31T14:04:00.000Z';
const approval = (last: string, state = 'waiting') =>
  PhoneApprovalSchema.parse({
    id: `pa_${'0'.repeat(23)}${last}`,
    sessionId: 'lizzette-id',
    agentName: 'lizzette',
    surface: 'terminal',
    raisedAt: AT,
    expiresAt: LATER,
    state,
  });
const code = DeviceCodeSchema.parse({
  id: `dc_${'0'.repeat(23)}1`,
  ferret: 'marlow-id',
  agentName: 'marlow',
  terminal: 'dev',
  service: 'github',
  code: 'ABCD-1234',
  host: 'github.com',
  path: '/login/device',
  amber: 'program',
  raisedAt: AT,
  expiresAt: LATER,
  state: 'waiting',
});

const kindWith = (answers: Record<string, unknown>, listError: unknown) =>
  signInRequestKind({
    call: async (route: string) => {
      if (route === 'GET /v1/agenda/asks') throw listError;
      const answer = answers[route];
      if (answer === undefined) throw new DaemonCallError(500, 'internal', 'it broke');
      return answer;
    },
  } as never);
const off = new DaemonCallError(0, 'plugin_paused', 'Agenda is off on this daemon.');

describe('the sign-in cards with Agenda off', () => {
  it('lists what still waits, as notices no count holds, each openable by its own id', async () => {
    const cards = await kindWith(
      {
        'GET /v1/phone-approvals': { approvals: [approval('1'), approval('2', 'timed-out')] },
        'GET /v1/device-codes': { requests: [code] },
      },
      off,
    ).list();
    expect(cards.map(card => [card.ask, card.title, card.runsOutAt, card.raisedAsNotice, card.pending])).toEqual([
      [approval('1').id, 'Approve on your phone', LATER, true, true],
      [code.id, 'Code for GitHub sign-in', LATER, true, true],
    ]);
  });

  it('is a sure "none" when both answered with none', async () => {
    const none = { 'GET /v1/phone-approvals': { approvals: [] }, 'GET /v1/device-codes': { requests: [] } };
    expect(await kindWith(none, off).list()).toEqual([]);
  });

  it('fails, never "none", when one of the two cannot be read', async () => {
    await expect(kindWith({ 'GET /v1/phone-approvals': { approvals: [] } }, off).list()).rejects.toThrow('it broke');
  });

  it('still gives the card of the list that answered when the other broke', async () => {
    const cards = await kindWith({ 'GET /v1/phone-approvals': { approvals: [approval('1')] } }, off).list();
    expect(cards.map(card => card.title)).toEqual(['Approve on your phone']);
  });

  it('still fails when Agenda is on and its list broke', async () => {
    const none = { 'GET /v1/phone-approvals': { approvals: [] }, 'GET /v1/device-codes': { requests: [] } };
    const broke = new DaemonCallError(500, 'internal', 'the list broke');
    await expect(kindWith(none, broke).list()).rejects.toThrow('the list broke');
  });
});
