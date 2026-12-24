import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { ProjectReposAnswer } from '../../../contract/index.ts';
import {
  MAY_NOT_LOOK_NOTE,
  type OutsideAsk,
  OUTSIDE_HOME_NOTE,
  STILL_REFUSED_NOTE,
  UNLOCK_FAILED_NOTE,
  type UnlockResult,
} from '../../../app/features/project-setup/outside-home.ts';
import { ReposSection } from '../../../app/features/project-setup/sections/repos-section.tsx';
import { clickEvent } from './support/client.ts';

const NONE = 'No repos found in this folder.';
const COULD_NOT_READ = 'Some folders could not be read, so repos in them may be missing.';
const refused = (repos: ProjectReposAnswer['repos'] = []): ProjectReposAnswer => ({
  repos,
  truncated: true,
  truncatedBy: 'refused',
});

const rig = (
  answers: ProjectReposAnswer[],
  ask?: {
    outside?: () => Promise<boolean>;
    probe?: () => Promise<UnlockResult>;
    unlock?: () => Promise<UnlockResult>;
  },
) => {
  let reads = 0;
  let unlocks = 0;
  const outside: OutsideAsk | undefined =
    ask === undefined
      ? undefined
      : {
          outside: ask.outside ?? (() => Promise.resolve(true)),
          probe: ask.probe ?? (() => Promise.resolve('waiting' as const)),
          unlock: () => {
            unlocks += 1;
            return (ask.unlock ?? (() => Promise.resolve('allowed' as const)))();
          },
        };
  const read = () => Promise.resolve(answers[Math.min(reads++, answers.length - 1)] as ProjectReposAnswer);
  return { read, outside, reads: () => reads, unlocks: () => unlocks };
};
const text = (m: Mounted): string => m.container.textContent ?? '';
const button = (m: Mounted): Element =>
  must(m.container.querySelector('[data-confirm-to-see] button'), 'the unlock button');

describe('a scan that was refused, on a project outside the home folder', () => {
  it('says why, offers the unlock, and never says there are no repos', async () => {
    const r = rig([refused()], {});
    const m = await mount(<ReposSection read={r.read} {...(r.outside ? { outside: r.outside } : {})} />);
    await settleUntil(() => text(m).includes(OUTSIDE_HOME_NOTE), 'the outside sentence', interact);
    expect(text(m)).not.toContain(NONE);
    expect(text(m)).not.toContain(COULD_NOT_READ);
    expect(button(m)).toBeDefined();
    await m.unmount();
  });

  it('scans again after the unlock lets the folder through', async () => {
    const r = rig([refused(), { repos: [{ path: 'zinc' }], truncated: false }], {});
    const m = await mount(<ReposSection read={r.read} {...(r.outside ? { outside: r.outside } : {})} />);
    await settleUntil(() => text(m).includes(OUTSIDE_HOME_NOTE), 'the outside sentence', interact);
    await interact(() => button(m).dispatchEvent(clickEvent()));
    await settleUntil(() => m.container.querySelector('[data-repos-summary]') !== null, 'the second scan', interact);
    expect(r.unlocks()).toBe(1);
    expect(r.reads()).toBe(2);
    expect(text(m)).not.toContain(OUTSIDE_HOME_NOTE);
    await m.unmount();
  });

  it('says "this device may not look there" when the daemon refuses the press itself, and offers no button', async () => {
    const r = rig([refused()], { unlock: () => Promise.resolve('not-allowed') });
    const m = await mount(<ReposSection read={r.read} {...(r.outside ? { outside: r.outside } : {})} />);
    await settleUntil(() => text(m).includes(OUTSIDE_HOME_NOTE), 'the outside sentence', interact);
    await interact(() => button(m).dispatchEvent(clickEvent()));
    await settleUntil(() => text(m).includes(MAY_NOT_LOOK_NOTE), 'the refusal', interact);
    expect(m.container.querySelector('[data-confirm-to-see]')).toBeNull();
    expect(r.reads()).toBe(1);
    await m.unmount();
  });

  it('keeps the offer while the person has not confirmed, and says so when the press itself failed', async () => {
    let attempt = 0;
    const r = rig([refused()], {
      unlock: () => (++attempt === 1 ? Promise.resolve('waiting') : Promise.reject(new Error('down'))),
    });
    const m = await mount(<ReposSection read={r.read} {...(r.outside ? { outside: r.outside } : {})} />);
    await settleUntil(() => text(m).includes(OUTSIDE_HOME_NOTE), 'the outside sentence', interact);
    await interact(() => button(m).dispatchEvent(clickEvent()));
    await settleUntil(() => r.unlocks() === 1, 'the first press', interact);
    expect(text(m)).toContain(OUTSIDE_HOME_NOTE);
    expect(r.reads()).toBe(1);
    await interact(() => button(m).dispatchEvent(clickEvent()));
    await settleUntil(() => text(m).includes(UNLOCK_FAILED_NOTE), 'the failed press', interact);
    expect(button(m)).toBeDefined();
    await m.unmount();
  });
});

describe('a scan that was refused for a device the machine never lets in', () => {
  it('says "this device may not look there" at once, and offers no unlock it could not use', async () => {
    const r = rig([refused()], { probe: () => Promise.resolve('not-allowed') });
    const m = await mount(<ReposSection read={r.read} {...(r.outside ? { outside: r.outside } : {})} />);
    await settleUntil(() => text(m).includes(MAY_NOT_LOOK_NOTE), 'the refusal', interact);
    expect(m.container.querySelector('[data-confirm-to-see]')).toBeNull();
    expect(text(m)).not.toContain(OUTSIDE_HOME_NOTE);
    expect(text(m)).not.toContain(NONE);
    expect(r.unlocks()).toBe(0);
    await m.unmount();
  });

  it('offers the unlock only when the quiet look says the passkey is what is missing', async () => {
    const r = rig([refused()], { probe: () => Promise.resolve('waiting') });
    const m = await mount(<ReposSection read={r.read} {...(r.outside ? { outside: r.outside } : {})} />);
    await settleUntil(() => text(m).includes(OUTSIDE_HOME_NOTE), 'the offer', interact);
    expect(button(m)).toBeDefined();
    await m.unmount();
  });

  it('keeps the old sentence and no button when the device is let in (the refusal is one unreadable subfolder) or the folder itself is refused', async () => {
    for (const seen of ['allowed', 'unreadable'] as const) {
      const r = rig([refused()], { probe: () => Promise.resolve(seen) });
      const m = await mount(<ReposSection read={r.read} {...(r.outside ? { outside: r.outside } : {})} />);
      await settleUntil(() => text(m).includes(COULD_NOT_READ), `the old sentence (${seen})`, interact);
      expect(m.container.querySelector('[data-confirm-to-see]')).toBeNull();
      expect(text(m)).not.toContain(OUTSIDE_HOME_NOTE);
      expect(text(m)).not.toContain(MAY_NOT_LOOK_NOTE);
      expect(text(m)).not.toContain(NONE);
      await m.unmount();
    }
  });

  it('keeps the old sentence when the press itself finds the folder refused for its own reasons', async () => {
    const r = rig([refused()], { unlock: () => Promise.resolve('unreadable') });
    const m = await mount(<ReposSection read={r.read} {...(r.outside ? { outside: r.outside } : {})} />);
    await settleUntil(() => text(m).includes(OUTSIDE_HOME_NOTE), 'the outside sentence', interact);
    await interact(() => button(m).dispatchEvent(clickEvent()));
    await settleUntil(() => text(m).includes(COULD_NOT_READ), 'the old sentence', interact);
    expect(m.container.querySelector('[data-confirm-to-see]')).toBeNull();
    await m.unmount();
  });

  it('after a press that let the folder through, a scan that is refused AGAIN says so and draws no button (passkey on every action)', async () => {
    const r = rig([refused(), refused()], {});
    const m = await mount(<ReposSection read={r.read} {...(r.outside ? { outside: r.outside } : {})} />);
    await settleUntil(() => text(m).includes(OUTSIDE_HOME_NOTE), 'the offer', interact);
    await interact(() => button(m).dispatchEvent(clickEvent()));
    await settleUntil(() => text(m).includes(STILL_REFUSED_NOTE), 'the honest sentence', interact);
    expect(r.reads()).toBe(2);
    expect(m.container.querySelector('[data-confirm-to-see]')).toBeNull();
    expect(text(m)).not.toContain(OUTSIDE_HOME_NOTE);
    expect(text(m)).not.toContain(NONE);
    await m.unmount();
  });
});

describe('a scan that was refused, but not for the outside-home reason', () => {
  it('keeps the old sentence for a folder inside the home, with no unlock and no "none"', async () => {
    const r = rig([refused()], { outside: () => Promise.resolve(false) });
    const m = await mount(<ReposSection read={r.read} {...(r.outside ? { outside: r.outside } : {})} />);
    await settleUntil(() => text(m).includes(COULD_NOT_READ), 'the old sentence', interact);
    expect(m.container.querySelector('[data-confirm-to-see]')).toBeNull();
    expect(text(m)).not.toContain(NONE);
    await m.unmount();
  });

  it('keeps the old sentence when the page cannot tell where the home folder is, and when it is not asked at all', async () => {
    const unknown = rig([refused()], { outside: () => Promise.reject(new Error('no')) });
    const a = await mount(
      <ReposSection read={unknown.read} {...(unknown.outside ? { outside: unknown.outside } : {})} />,
    );
    await settleUntil(() => text(a).includes(COULD_NOT_READ), 'the old sentence', interact);
    expect(a.container.querySelector('[data-confirm-to-see]')).toBeNull();
    await a.unmount();
    const none = rig([refused()]);
    const b = await mount(<ReposSection read={none.read} />);
    await settleUntil(() => text(b).includes(COULD_NOT_READ), 'the old sentence', interact);
    expect(text(b)).not.toContain(NONE);
    await b.unmount();
  });

  it('still lists the repos it has beside the sentence, and keeps the other reasons and the real "none" in their own words', async () => {
    const some = rig([refused([{ path: 'zinc' }])], { outside: () => Promise.resolve(false) });
    const a = await mount(<ReposSection read={some.read} {...(some.outside ? { outside: some.outside } : {})} />);
    await settleUntil(() => text(a).includes(COULD_NOT_READ), 'the old sentence', interact);
    expect(a.container.querySelector('[data-repos-summary]')?.textContent).toBe('1 repo.');
    await a.unmount();
    const slow = rig([{ repos: [], truncated: true, truncatedBy: 'time' }]);
    const b = await mount(<ReposSection read={slow.read} />);
    await settleUntil(() => text(b).includes('ran out of time'), 'the time sentence', interact);
    expect(text(b)).toContain(NONE);
    await b.unmount();
    const empty = rig([{ repos: [], truncated: false }]);
    const c = await mount(<ReposSection read={empty.read} />);
    await settleUntil(() => text(c).includes(NONE), 'the real none', interact);
    await c.unmount();
  });
});

describe('a scan that failed outright', () => {
  const failing = (cause: unknown) => {
    const read = () => Promise.reject(cause);
    return read;
  };
  const withStatus = (status: number, code: string, message: string): Error =>
    Object.assign(new Error(message), { status, code });

  it('offers Try again when asking again can help (a server error), and not for a refusal of a grant', async () => {
    const down = await mount(<ReposSection read={failing(withStatus(500, 'internal', 'the daemon is busy'))} />);
    await settleUntil(() => text(down).includes('the daemon is busy'), 'the failure', interact);
    expect([...down.container.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Try again']);
    await down.unmount();
    const refusedGrant = await mount(
      <ReposSection read={failing(withStatus(403, 'grant_device_not_granted', 'this device may not look there'))} />,
    );
    await settleUntil(() => text(refusedGrant).includes('may not look there'), 'the refusal', interact);
    expect(refusedGrant.container.querySelectorAll('button')).toHaveLength(0);
    await refusedGrant.unmount();
    // The daemon could not decide: asking again may pass, so Try again stays.
    const undecided = await mount(
      <ReposSection read={failing(withStatus(403, 'grant_undetermined', 'could not decide just now'))} />,
    );
    await settleUntil(() => text(undecided).includes('could not decide'), 'the undecided refusal', interact);
    expect([...undecided.container.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Try again']);
    await undecided.unmount();
  });
});
