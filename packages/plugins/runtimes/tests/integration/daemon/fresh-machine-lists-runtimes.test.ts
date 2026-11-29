import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(180_000);

/**
 * Sweep S-1 (HIGH): a machine with nothing on it could not list its runtimes. `GET /v1/runtimes` answered
 * `409 fleet_catalog_unreadable` ("expected nonoptional, received undefined" at `components.settings.ferretry-claude-comfort.harness`)
 * because the kernel's live port handed the Claude kit out as an empty stand-in that answered `'harness' in kit` with no. Every
 * test that composed Runtimes through the test host, or over seeded files, passed: only the real daemon on an EMPTY home shows it.
 *
 * This boots the real daemon exactly so: EMPTY `FY_HOME`, every plugin at its default, nothing seeded.
 */
let daemon: FreshDaemon;

beforeAll(async () => {
  daemon = await startFreshDaemon();
});

afterAll(async () => {
  await daemon?.stop();
});

describe('a machine with nothing on it', () => {
  it('lists its runtimes: none, and no refusal', async () => {
    const listed = await daemon.call('GET', '/v1/runtimes');

    expect([listed.status, listed.text]).toEqual([200, JSON.stringify({ format: 'none', runtimes: [] })]);
  });

  it('says it is not set up, and why nothing is read as damaged', async () => {
    const machine = await daemon.call('GET', '/v1/runtimes/machine');

    expect(machine.status, machine.text).toBe(200);
    expect(machine.json).toMatchObject({ format: 'none', setUp: false });
    expect(daemon.logs()).not.toContain('fleet could not be published');
    expect(daemon.logs()).not.toContain('could not be read');
  });
});
