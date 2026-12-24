import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { REMINDER_ZONE_STATE, UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

const BUDGETS = {
  timeZone: 'UTC',
  publicFeed: false,
  budgets: { work: { daily: { hard: 12 }, weekly: { hard: 60 } } },
};

test('a normal owner device updates the reminder zone in runtime state, never usage.yaml, and budgets do not move', async () => {
  const h = await testHost({
    plugins: [usage],
    clock: fixedClock('2026-12-18T05:15:00Z'),
    fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins: fakeLogins() },
    config: { 'usage.yaml': BUDGETS },
  });
  try {
    await h.runJob('usage-budget');
    const before = (await h.provided(UsagePort).budgets()).budgets[0]!.budget;
    const body = { timeZone: 'America/Los_Angeles' };
    const device = { kind: 'device', holder: 'dev_owner', capabilities: ['fleet.use'] } as const;
    expect((await h.request('POST', '/v1/usage/time-zone', { body, as: { ...device, capabilities: [] } })).status).toBe(
      403,
    );
    expect(h.state('usage').raw(REMINDER_ZONE_STATE)).toBeUndefined();
    expect((await h.request('POST', '/v1/usage/time-zone', { body, as: device })).status).toBe(200);
    expect(await h.provided(UsagePort).reminderTimeZone()).toBe(body.timeZone);
    expect(JSON.parse(h.state('usage').raw(REMINDER_ZONE_STATE)!)).toMatchObject(body);
    await h.runJob('usage-budget');
    expect((await h.provided(UsagePort).budgets()).budgets[0]!.budget).toEqual(before);
    expect((await h.request('POST', '/v1/usage/time-zone', { body })).status).toBe(403);
    expect(
      (await h.request('POST', '/v1/usage/time-zone', { body, as: { kind: 'ferret', id: 'agent-one' } })).status,
    ).toBe(403);
    const unrelated = await h.request('POST', '/v1/usage/time-zone', {
      body: { timeZone: 'UTC', publicFeed: true },
      as: device,
    });
    expect(unrelated.status).toBe(400);
    expect(await h.provided(UsagePort).reminderTimeZone()).toBe(body.timeZone);
  } finally {
    await h.stop();
  }
});

test('a report with usage.yaml unreadable still lands, in runtime state only: no config write exists for Gate to be asked about', async () => {
  const h = await testHost({
    plugins: [usage],
    clock: fixedClock('2026-12-18T05:15:00Z'),
    fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins: fakeLogins() },
    config: { 'usage.yaml': BUDGETS },
  });
  try {
    const device = { kind: 'device', holder: 'dev_owner', capabilities: ['fleet.use'] } as const;
    const reported = await h.request('POST', '/v1/usage/time-zone', {
      body: { timeZone: 'Asia/Tokyo' },
      as: device,
    });
    expect(reported.status).toBe(200);
    // The owner mid-edit: the stored file is replaced by something the schema refuses. A report neither reads nor patches it.
    const broken = 'budgets: [unterminated';
    h.setConfig('usage.yaml', broken);
    const moves = h.configChanges.length;
    const again = await h.request('POST', '/v1/usage/time-zone', {
      body: { timeZone: 'Europe/Paris' },
      as: device,
    });
    expect(again.status).toBe(200);
    expect(await h.provided(UsagePort).reminderTimeZone()).toBe('Europe/Paris');
    // The report moved no config file and held no edit: usage.yaml stays as the owner left it.
    expect(h.configChanges).toHaveLength(moves);
    expect(h.configChanges.some(change => change.state === 'held')).toBe(false);
    const probe = h.state('usage').raw(REMINDER_ZONE_STATE);
    expect(JSON.parse(probe!)).toMatchObject({ timeZone: 'Europe/Paris' });
  } finally {
    await h.stop();
  }
});

test('a damaged reminder-zone.json reads as no zone, never the host zone; a report this run answers', async () => {
  const h = await testHost({
    plugins: [usage],
    clock: fixedClock('2026-12-18T05:15:00Z'),
    fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins: fakeLogins() },
    config: { 'usage.yaml': BUDGETS },
  });
  let again: Awaited<ReturnType<typeof h.restart>> | undefined;
  try {
    // The zone is read as Usage starts, so the file is damaged BEFORE a start.
    h.state('usage').plant(REMINDER_ZONE_STATE, '{ garbage');
    again = await h.restart();
    expect(await again.provided(UsagePort).reminderTimeZone()).toBeUndefined();
    expect(again.provided(UsagePort).reportedTimeZone()).toBeUndefined();
  } finally {
    await (again ?? h).stop();
  }
});

test('reportedTimeZone answers only a zone a device really reported: never the computer’s own, never a read, and synchronously', async () => {
  const h = await testHost({
    plugins: [usage],
    clock: fixedClock('2026-12-18T05:15:00Z'),
    fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins: fakeLogins() },
    config: { 'usage.yaml': BUDGETS },
  });
  try {
    await h.runJob('usage-budget');
    const port = h.provided(UsagePort);
    // No device has reported: reminderTimeZone falls back to the computer's zone, reportedTimeZone says nothing.
    expect(await port.reminderTimeZone()).toBeDefined();
    expect(port.reportedTimeZone()).toBeUndefined();
    const device = { kind: 'device', holder: 'dev_owner', capabilities: ['fleet.use'] } as const;
    const body = { timeZone: 'America/Los_Angeles' };
    expect((await h.request('POST', '/v1/usage/time-zone', { body, as: device })).status).toBe(200);
    expect(port.reportedTimeZone()).toBe('America/Los_Angeles');
  } finally {
    await h.stop();
  }
});

test('a stored zone is in reportedTimeZone soon after a fresh start, with no budget tick and no notice', async () => {
  const h = await testHost({
    plugins: [usage],
    clock: fixedClock('2026-12-18T05:15:00Z'),
    fakes: { ferrets: new FakeFerrets(), conversation: fakeConversation(), logins: fakeLogins() },
    config: { 'usage.yaml': BUDGETS },
  });
  let again: Awaited<ReturnType<typeof h.restart>> | undefined;
  try {
    const device = { kind: 'device', holder: 'dev_owner', capabilities: ['fleet.use'] } as const;
    expect(
      (await h.request('POST', '/v1/usage/time-zone', { body: { timeZone: 'Asia/Singapore' }, as: device })).status,
    ).toBe(200);
    again = await h.restart();
    const port = again.provided(UsagePort);
    // No job was run on the new host: only the start itself can have read the file.
    for (let turn = 0; turn < 200 && port.reportedTimeZone() === undefined; turn += 1)
      await new Promise(resolve => setTimeout(resolve, 5));
    expect(port.reportedTimeZone()).toBe('Asia/Singapore');
  } finally {
    await (again ?? h).stop();
  }
});
