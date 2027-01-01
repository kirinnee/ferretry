import { describe, expect, test } from 'bun:test';
import { pacific, RulesController } from '../../../cli/lib/rules.ts';

const AT = '2026-12-24T20:00:00.000Z';
const rule = (over: Record<string, unknown> = {}) => ({
  id: 'R1',
  words: 'stop asking me before small fixes',
  at: AT,
  writtenBy: 'ferret',
  source: 'ferret-note',
  ...over,
});

/** The daemon's answers to the verbs, queued; every call is kept. */
const rig = (...answers: unknown[]) => {
  const calls: {
    route: string;
    request?: { params?: Record<string, string>; query?: Record<string, string>; body?: unknown };
  }[] = [];
  const out: string[] = [];
  const queue = [...answers];
  const controller = new RulesController(
    {
      call: async (route, request) => {
        calls.push({ route, ...(request === undefined ? {} : { request }) });
        return { inForce: [], waiting: [], ...(queue.shift() as object) };
      },
    },
    { out: text => void out.push(text) },
    'lead',
  );
  return { controller, calls, out };
};

describe('the time the owner reads is Pacific', () => {
  test('a stamp is shown in Pacific time with the zone, and text that is no time is shown as it is', () => {
    expect(pacific(AT).replaceAll(/\s/gu, ' ')).toBe('Dec 24, 12:00 PM PST');
    expect(pacific('not a time')).toBe('not a time');
  });
});

describe('fy agenda rule add | replace | drop, and fy agenda rules', () => {
  test('add: says it is written and waits for the owner’s yes, and lists what holds apart from what waits', async () => {
    const { controller, calls, out } = rig({
      rule: rule(),
      inForce: [
        rule({ id: 'R5', writtenBy: 'owner', source: 'owner-message', words: 'owner set this', approvedAt: AT }),
      ],
      waiting: [rule(), rule({ id: 'R6', replaces: 'R5' })],
    });
    await controller.add('stop asking me before small fixes');
    expect(calls[0]?.route).toBe('POST /v1/ferrets/:ferretId/agenda-rules');
    expect(calls[0]?.request?.params).toEqual({ ferretId: 'lead' });
    expect(calls[0]?.request?.body).toEqual({ action: 'add', words: 'stop asking me before small fixes' });
    const text = out.join('');
    expect(text).toContain('Rule R1 written down.');
    expect(text).toContain('Rules in force now (1):');
    expect(text).toContain("Waiting for the owner's yes (2), they allow nothing yet:");
    expect(text).toContain('[takes the place of R5]');
    expect(text).toContain('(set by the owner)');
    expect(text).toContain("It WAITS for the owner's yes");
    expect(text).toContain('Same subject as an older one?');
    expect(text).toContain('It is kept for this session');
  });

  test('add of words the owner said waits too; words already approved are only named', async () => {
    const said = rule({ source: 'owner-message' });
    const first = rig({ rule: said, waiting: [said] });
    await first.controller.add('stop asking me before small fixes');
    expect(first.out.join('')).toContain("It WAITS for the owner's yes");
    const approved = { ...said, approvedAt: AT };
    const again = rig({ rule: approved, same: true, inForce: [approved] });
    await again.controller.add('stop asking me before small fixes');
    expect(again.out.join('')).toContain('Already kept as R1: nothing new was made.');
    expect(again.out.join('')).not.toContain('WAITS');
  });

  test('replace: a rule in force holds until the owner’s yes to the new one; one that waited is gone at once', async () => {
    const fresh = rule({ id: 'R2', words: 'ask only before anything that costs money', replaces: 'R1' });
    const { controller, calls, out } = rig({ rule: fresh, waiting: [fresh] });
    await controller.replace('R1', 'ask only before anything that costs money');
    expect(calls[0]?.request?.body).toEqual({
      action: 'replace',
      id: 'R1',
      words: 'ask only before anything that costs money',
    });
    expect(out.join('')).toContain("R2 is written down for R1, which holds until the owner's yes.");
    expect(out.join('')).toContain("It WAITS for the owner's yes");
    const waited = rig({ rule: rule({ id: 'R2' }) });
    await waited.controller.replace('R1', 'x y z');
    expect(waited.out.join('')).toContain('R1 is replaced by R2.');
  });

  test('drop: says the rule no longer holds, and lists what is left', async () => {
    const left = rule({ id: 'R2' });
    const { controller, out } = rig({ rule: rule({ endedAt: AT, endedBy: 'ferret', dropped: true }), inForce: [left] });
    await controller.drop('R1');
    expect(out.join('')).toContain('R1 no longer holds.');
    expect(out.join('')).toContain('Rules in force now (1):');
  });

  test('rules: lists those in force; with --all also the ended ones, replaced or dropped; none says so', async () => {
    const ended = [
      rule({ id: 'R1', endedAt: AT, endedBy: 'owner', replacedBy: 'R2' }),
      rule({ id: 'R3', endedAt: AT, endedBy: 'ferret', dropped: true }),
    ];
    const all = rig({ inForce: [rule({ id: 'R2' })], ended });
    await all.controller.list(true);
    expect(all.calls[0]?.request?.query).toEqual({ all: '1' });
    const text = all.out.join('');
    expect(text).toContain('Rules in force now (1):');
    expect(text).toContain('Ended:');
    expect(text).toContain('by owner, replaced by R2]');
    expect(text).toContain('by ferret, dropped]');
    const none = rig({ inForce: [] });
    await none.controller.list(false);
    expect(none.calls[0]?.request?.query).toBeUndefined();
    expect(none.out.join('')).toContain('Rules in force now (0):');
    const noEnded = rig({ inForce: [rule()] });
    await noEnded.controller.list(true);
    expect(noEnded.out.join('')).not.toContain('Ended:');
  });

  test('rules on a damaged file says the damage and never a count of rules', async () => {
    const { controller, out } = rig({ inForce: [], damaged: 'the rules file could not be read' });
    await controller.list(false);
    expect(out.join('')).toContain('The rules file is damaged and was left as it is: the rules file could not be read');
    expect(out.join('')).not.toContain('Rules in force');
  });
});

describe('one chosen item for waiting rules', () => {
  test('on sends only the chosen id; add and replace keep directing a second rule to the same item', async () => {
    const { controller, calls, out } = rig(
      { agendaItem: 'A3' },
      { rule: rule(), waiting: [rule()], agendaItem: 'A3' },
      { rule: rule({ id: 'R2' }), waiting: [rule({ id: 'R2' })], agendaItem: 'A3' },
    );
    await controller.on('^A3');
    expect(calls[0]?.request?.body).toEqual({ action: 'on', item: 'A3' });
    await controller.add('use plain words');
    await controller.replace('R1', 'use concrete words');
    expect(out.every(text => text.includes('^A3'))).toBe(true);
    expect(out.every(text => text.includes('Got it only acknowledges the item; it never approves a rule.'))).toBe(true);
    expect(
      out.every(text => text.includes('read `fy agenda rules` and put any still waiting on one open item again.')),
    ).toBe(true);
    expect(out.at(-1)).toContain('same item');
    const unlinked = rig({ rule: rule(), waiting: [rule()] });
    await unlinked.controller.add('use plain words');
    expect(unlinked.out[0]).toContain('fy agenda rule on <item>');
    expect(unlinked.out[0]).toContain(
      'ONE open got-it item you raised for them alone, with no answer on it: it closes by itself when all are decided',
    );
    expect(unlinked.out[0]).toContain('Got it only acknowledges the item');
  });
});
