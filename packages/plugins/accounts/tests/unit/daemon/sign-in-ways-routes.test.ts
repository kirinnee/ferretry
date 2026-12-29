import { describe, expect, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { deviceStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { ferret, fixedClock, testHost, type TestHost } from '@ferretry/kernel/testing';
import should from 'should';
import accounts from '../../../daemon/index.ts';

/**
 * The steps Ferretry keeps for sites, over the wire: the owner reads them and forgets one exact address; a ferret and a
 * device that may not configure secrets are refused; a file that cannot be read is said so and never written over.
 */

const def = accounts.manifest.data.state.find(file => file.name === 'sign-in-ways') as StateFileDef;
const STEPS = [
  { origin: 'https://login.example.com', kind: 'username' },
  { origin: 'https://login.example.com', kind: 'password' },
  { origin: 'https://login.example.com', kind: 'code', codeFrom: 'app' },
];
const kept = (start: string, workedAt: string) => ({ start, steps: STEPS, learnedAt: workedAt, workedAt });

async function host(admission?: StandInAdmission) {
  return await testHost({
    plugins: [accounts],
    ...(admission === undefined ? {} : { gate: admission }),
    clock: fixedClock('2026-12-27T12:00:00.000Z'),
    fakes: {
      vault: new FakeVault(),
      sealed: new FakeSealedDocuments(),
      asks: new StubAsksV2Store().view('accounts'),
      gate: { audit: async () => undefined },
    },
  });
}
const plant = (h: TestHost, ways: unknown) => h.state('accounts').plant(def, JSON.stringify({ format: 1, ways }));
const PATH = '/v1/accounts/sign-in-ways';
const word = (start: string) => ({ query: { start } });

describe('GET /v1/accounts/sign-in-ways', () => {
  it('should answer the ways, the one that worked last first, with no name and no password', async () => {
    const h = await host();
    try {
      plant(h, [
        kept('https://old.example.com', '2026-12-20T00:00:00.000Z'),
        kept('https://new.example.com', '2026-12-26T00:00:00.000Z'),
      ]);
      const answer = await h.request('GET', '/v1/accounts/sign-in-ways');
      should(answer.status).equal(200);
      const body = answer.json<{ v: number; ways: { start: string; workedAt: string; learnedAt?: string }[] }>();
      should(body.ways.map(each => each.start)).eql(['https://new.example.com', 'https://old.example.com']);
      should(Object.keys(body.ways[0] ?? {}).sort()).eql(['start', 'steps', 'workedAt']);
    } finally {
      await h.stop();
    }
  });

  it('should answer an empty list for a home that never kept a way', async () => {
    const h = await host();
    try {
      should((await h.request('GET', '/v1/accounts/sign-in-ways')).json()).eql({ v: 1, ways: [] });
    } finally {
      await h.stop();
    }
  });

  it('should refuse a ferret', async () => {
    const h = await host();
    try {
      should((await h.request('GET', '/v1/accounts/sign-in-ways', { as: ferret('F1') })).status).equal(403);
    } finally {
      await h.stop();
    }
  });

  it('should say a file it cannot read in one sentence, never an empty list', async () => {
    const h = await host();
    try {
      h.state('accounts').plant(def, '{"format":1,"ways":"not a list"}');
      const answer = await h.request('GET', '/v1/accounts/sign-in-ways');
      should(answer.status).equal(500);
      should(answer.json<{ code: string; error?: string }>().code).equal('sign_in_ways_unreadable');
      should(answer.body)
        .match(/cannot be read right now/u)
        .and.not.match(/not a list/u);
    } finally {
      await h.stop();
    }
  });
});

describe('DELETE /v1/accounts/sign-in-ways', () => {
  it('should forget the ONE exact address and not its sibling subdomain or port', async () => {
    const h = await host();
    try {
      const at = '2026-12-26T00:00:00.000Z';
      plant(h, [
        kept('https://example.com', at),
        kept('https://www.example.com', at),
        kept('https://example.com:8443', at),
      ]);
      const gone = await h.request('DELETE', PATH, word('https://example.com'));
      should(gone.json()).eql({ start: 'https://example.com', forgotten: true });
      const left = JSON.parse(h.state('accounts').raw(def) ?? '{}') as { ways: { start: string }[] };
      should(left.ways.map(each => each.start).sort()).eql(['https://example.com:8443', 'https://www.example.com']);
      const again = await h.request('DELETE', PATH, word('https://example.com'));
      should(again.status).equal(200);
      should(again.json()).eql({ start: 'https://example.com', forgotten: false });
    } finally {
      await h.stop();
    }
  });

  it('should refuse anything but one exact address, and change nothing', async () => {
    const h = await host();
    try {
      plant(h, [kept('https://example.com', '2026-12-26T00:00:00.000Z')]);
      const before = h.state('accounts').raw(def);
      for (const bad of ['https://example.com/login', 'example.com', '*', '']) {
        should((await h.request('DELETE', PATH, word(bad))).status).equal(400);
      }
      should((await h.request('DELETE', '/v1/accounts/sign-in-ways')).status).equal(400);
      should(h.state('accounts').raw(def)).equal(before);
    } finally {
      await h.stop();
    }
  });

  it('should refuse a ferret, and a device that may read secrets but not configure them', async () => {
    const asFerret = await host();
    try {
      plant(asFerret, [kept('https://example.com', '2026-12-26T00:00:00.000Z')]);
      const before = asFerret.state('accounts').raw(def);
      should(
        (await asFerret.request('DELETE', PATH, { ...word('https://example.com'), as: ferret('F1') })).status,
      ).equal(403);
      should(asFerret.state('accounts').raw(def)).equal(before);
    } finally {
      await asFerret.stop();
    }

    let remote = false;
    const narrow = { ...FULL_DEVICE_GRANTS, secrets: { use: true, configure: false } };
    const admission = new StandInAdmission(() =>
      remote ? deviceStanding('device-ways', narrow, true) : ownerStanding(),
    );
    const guarded = await host(admission);
    try {
      plant(guarded, [kept('https://example.com', '2026-12-26T00:00:00.000Z')]);
      const before = guarded.state('accounts').raw(def);
      remote = true;
      should((await guarded.request('GET', '/v1/accounts/sign-in-ways')).status).equal(200);
      const refused = await guarded.request('DELETE', PATH, word('https://example.com'));
      should(refused.status).equal(403);
      expect(refused.json<{ code: string }>().code).toBe('grant_device_not_granted');
      should(guarded.state('accounts').raw(def)).equal(before);
    } finally {
      await guarded.stop();
    }
  });

  it('should change nothing and say so when the file cannot be read', async () => {
    const h = await host();
    try {
      const damaged = '{"format":1,"ways":"not a list"}';
      h.state('accounts').plant(def, damaged);
      const answer = await h.request('DELETE', PATH, word('https://example.com'));
      should(answer.status).equal(500);
      should(answer.json<{ code: string }>().code).equal('sign_in_ways_unreadable');
      should(h.state('accounts').raw(def)).equal(damaged);
    } finally {
      await h.stop();
    }
  });
});
