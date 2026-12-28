import { describe, expect, it } from 'bun:test';
import { isInsideFolder, outsideAskFor } from '../../../app/features/project-setup/outside-home.ts';
import { type Call, refusal, scripted } from './support/client.ts';

const LIST = 'GET /v1/projects/folders';
const home = { path: '/home/k', crumbs: [], entries: [], truncated: false };

describe('where a project folder is against the home folder', () => {
  it('holds whole path segments only', () => {
    expect(isInsideFolder('/home/k', '/home/k')).toBe(true);
    expect(isInsideFolder('/home/k/work/app', '/home/k')).toBe(true);
    expect(isInsideFolder('/home/k/work/app', '/home/k/')).toBe(true);
    expect(isInsideFolder('/home/katelyn/app', '/home/kate')).toBe(false);
    expect(isInsideFolder('/work/app', '/home/k')).toBe(false);
    expect(isInsideFolder('/anything', '/')).toBe(true);
  });

  it('asks the daemon where the home folder is, and answers outside or inside', async () => {
    const calls: Call[] = [];
    const client = scripted({ [LIST]: home }, calls);
    expect(await outsideAskFor(client, '/work/app').outside()).toBe(true);
    expect(await outsideAskFor(client, '/home/k/app').outside()).toBe(false);
    expect(calls[0]?.query).toEqual({ path: '~' });
  });

  it('does not guess when the home folder cannot be read', async () => {
    const client = scripted({ [LIST]: refusal(500, 'no') });
    await expect(outsideAskFor(client, '/work/app').outside()).rejects.toThrow('no');
  });
});

describe('the unlock press', () => {
  it('lists the project folder as a PRESS (not quiet), so the passkey step-up is asked for, and says allowed when it passes', async () => {
    const calls: Call[] = [];
    const client = scripted({ [LIST]: { ...home, path: '/work/app' } }, calls);
    expect(await outsideAskFor(client, '/work/app').unlock()).toBe('allowed');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.query).toEqual({ path: '/work/app' });
    expect(calls[0]?.quiet).toBe(false);
  });

  it('looks quietly first (no prompt) and says the same three things', async () => {
    const calls: Call[] = [];
    const client = scripted({ [LIST]: refusal(403, 'off', 'grant_device_not_granted') }, calls);
    expect(await outsideAskFor(client, '/work/app').probe()).toBe('not-allowed');
    expect(calls[0]?.quiet).toBe(true);
    const waiting = scripted({ [LIST]: refusal(403, 'needs the passkey', 'grant_step_up_required') });
    expect(await outsideAskFor(waiting, '/work/app').probe()).toBe('waiting');
    expect(await outsideAskFor(scripted({ [LIST]: home }), '/work/app').probe()).toBe('allowed');
  });

  it('says waiting while the step-up is not done, not-allowed for any other refusal, and does not hide a failure', async () => {
    const waiting = scripted({ [LIST]: refusal(403, 'needs the passkey', 'grant_step_up_required') });
    expect(await outsideAskFor(waiting, '/work/app').unlock()).toBe('waiting');
    const never = scripted({ [LIST]: refusal(403, 'off', 'grant_refused') });
    expect(await outsideAskFor(never, '/work/app').unlock()).toBe('not-allowed');
    // A refusal that is the FOLDER's own (gone, unreadable, too large, private) is not about this device: neither word.
    for (const code of ['folder_refused', 'folder_too_large', 'private_folder']) {
      const folder = scripted({ [LIST]: refusal(403, 'the folder', code) });
      expect(await outsideAskFor(folder, '/work/app').unlock()).toBe('unreadable');
      expect(await outsideAskFor(folder, '/work/app').probe()).toBe('unreadable');
    }
    const broken = scripted({ [LIST]: refusal(500, 'boom') });
    await expect(outsideAskFor(broken, '/work/app').unlock()).rejects.toThrow('boom');
  });
});
