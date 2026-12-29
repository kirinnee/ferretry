/**
 * A REAL daemon and `gh` in a project that is linked to GitHub, with no line to the outside: nobody is asked, nobody is told to install it, and
 * the reason is said where the person and the ferret look. The download itself is the nightly row's (`tests/realworld/own-gh.realworld.test.ts`).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { COMPUTER_HAS_GH, linkedMachine, NO_GH_HERE } from '../support/linked-machine.ts';

setDefaultTimeout(240_000);

describe('a computer without gh', () => {
  let machine: Awaited<ReturnType<typeof linkedMachine>>;
  beforeAll(async () => {
    machine = await linkedMachine(NO_GH_HERE);
  });
  afterAll(async () => {
    await machine?.daemon.stop();
  });

  it('fetches nothing before a project is linked, and says when it will', async () => {
    expect(await machine.program()).toEqual({ state: 'none' });
    expect((await machine.gh('--version')).refused).toContain('once a project is linked to a GitHub account');
    expect(await machine.program()).toEqual({ state: 'none' });
  });

  it('linking the project sets the download going; without a line both read why, and what to do meanwhile', async () => {
    expect((await machine.link()).status).toBe(200);
    expect(await machine.until('failed', 30_000)).toEqual({
      state: 'failed',
      reason: 'gh could not be downloaded: its server was not reached. Check the connection and try again.',
    });
    const refused = (await machine.gh('--version')).refused;
    expect(refused).toStartWith('Ferretry gets gh by itself, and that has not worked yet: ');
    expect(refused).toEndWith('Do not install gh yourself; use git meanwhile.');
  });

  it('"Try again" asks again, and a restart asks again by itself', async () => {
    expect((await machine.daemon.call('POST', '/v1/git-accounts/gh-program')).status).toBe(200);
    expect((await machine.until('failed', 30_000)).state).toBe('failed');
    await machine.daemon.restart();
    expect((await machine.until('failed', 60_000)).state).toBe('failed');
  });
});

describe.skipIf(!COMPUTER_HAS_GH)('a computer with a gh of its own', () => {
  let machine: Awaited<ReturnType<typeof linkedMachine>>;
  beforeAll(async () => {
    machine = await linkedMachine();
  });
  afterAll(async () => {
    await machine?.daemon.stop();
  });

  it('runs that one and fetches nothing, linked or not', async () => {
    expect(await machine.program()).toEqual({ state: 'here' });
    await machine.link();
    const said = await machine.gh('--version');
    expect([said.exitCode, said.stdout?.startsWith('gh version ')]).toEqual([0, true]);
    expect(await machine.program()).toEqual({ state: 'here' });
  });
});
