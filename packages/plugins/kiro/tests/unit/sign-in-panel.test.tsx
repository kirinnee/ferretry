import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { ensureOwnSignInRuntime, type RuntimeMaker } from '@ferretry/plugin-runtimes/contract';
import { type KiroSignInApi, KiroSignInPanel } from '../../app/features/sign-in-panel.tsx';
import { folderOf, terminalLine } from '../../app/features/sign-in-words.ts';
import type { KiroSignInFlowView, KiroSignInLook, KiroSignInView } from '../../contract/index.ts';
import { CODE, LINKS } from '../support/sign-in-world.ts';

ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const KIRO_TOOL = { key: 'kiro', label: 'Kiro' };
const EXPIRES = '2026-12-28T18:10:00.000Z' as never;
const PROGRAM = '/home/owner/.ferretry/state/kiro/downloads/kiro 3.11.1/kiro-cli';
const LINK: KiroSignInFlowView = {
  state: 'awaiting-approval',
  with: 'google',
  expiresAt: EXPIRES,
  verificationUrl: LINKS.google,
  userCode: CODE,
};
const settle = async (turns = 12): Promise<void> => {
  for (let turn = 0; turn < turns; turn += 1)
    await interact(() => new Promise<void>(resolve => setTimeout(resolve, 1)));
};
const text = (): string => view?.container.textContent ?? '';
const find = (name: string): HTMLElement | null =>
  view?.container.querySelector<HTMLElement>(`[data-kiro-${name}]`) ?? null;
const press = async (name: string): Promise<void> => {
  await interact(() => must(find(name), name).click());
  await settle();
};

/** A daemon the case moves by hand, and what the page asked of it. */
function daemon(first: Partial<KiroSignInView> = {}, look: KiroSignInLook = { signedIn: 'no', program: PROGRAM }) {
  const calls: string[] = [];
  const now = {
    view: { flow: { state: 'idle' }, spends: 'key', ...first } as KiroSignInView,
    look,
    runtime: 'kiro' as string | Error,
  };
  const api: KiroSignInApi = {
    read: async () => now.view,
    look: async () => {
      calls.push('look');
      return now.look;
    },
    start: async way => {
      calls.push(`start ${way}`);
      now.view = { flow: { state: 'starting', with: way, expiresAt: EXPIRES }, spends: 'this-computer' };
      return now.view;
    },
    cancel: async () => {
      calls.push('cancel');
      now.view = { flow: { state: 'idle' }, spends: 'key' };
      return now.view;
    },
    use: async what => {
      calls.push(`use ${what}`);
      now.view = { flow: { state: 'idle' }, spends: what };
      return now.view;
    },
    runtime: async () => {
      calls.push('runtime');
      if (now.runtime instanceof Error) throw now.runtime;
      return now.runtime;
    },
  };
  return { api, calls, now };
}
const show = async (api: KiroSignInApi, more: Partial<Parameters<typeof KiroSignInPanel>[0]> = {}) => {
  view = await mount(<KiroSignInPanel api={api} clock={() => 0} pollMs={1} {...more} />);
  await settle();
};

describe('Sign in to Kiro', () => {
  it('signed out: Google, GitHub or AWS, a key and another way beside them; one press starts that one', async () => {
    const d = daemon();
    await show(d.api, { onUseKey: () => undefined });
    expect(text()).toContain('Sign in to Kiro with:');
    expect(text()).toContain('The runtimes on this computer’s sign-in then use this one account.');
    expect([...must(view, 'view').container.querySelectorAll('[data-kiro-way]')].map(item => item.textContent)).toEqual(
      ['Google', 'GitHub', 'AWS Builder ID'],
    );
    expect(find('use-key')?.textContent).toBe('Use a key instead');
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-kiro-way="github"]'), 'GitHub').click(),
    );
    expect(d.calls).toContain('start github');
  });

  it('the link, the code, and "Signed in" by itself; the page is told once and the runtime is made once', async () => {
    const d = daemon();
    let told = 0;
    // A page that hands a new function at every paint must not start a new look at every paint.
    await show(d.api, { onSignedIn: () => void told++ });
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-kiro-way="google"]'), 'Google').click(),
    );
    d.now.view = { flow: LINK, spends: 'this-computer' };
    await settle();
    const open = must(view?.container.querySelector<HTMLAnchorElement>('[data-sign-in-open]'), 'Open');
    expect(open.textContent).toBe('Open Kiro');
    expect(open.getAttribute('href')).toBe(LINKS.google);
    expect(text()).toContain('1 · Open Kiro’s page, on any device.');
    expect(text()).toContain('2 · Check that Kiro shows the same code:');
    expect(find('code')?.textContent).toBe(CODE);
    expect(text()).toContain('Go on only if you started this sign-in yourself.');
    expect(text()).not.toContain('https://');
    const looks = d.calls.filter(call => call === 'look').length;
    await settle(30);
    // Waiting reads the state again and again; it never starts Kiro.
    expect(d.calls.filter(call => call === 'look').length).toBe(looks);
    d.now.look = { signedIn: 'yes', program: PROGRAM };
    d.now.view = { flow: { state: 'signed-in' }, spends: 'this-computer' };
    await settle(30);
    expect(text()).toContain('Signed in on this computer. Start a ferret with kiro.');
    // The long path stands behind one press.
    expect(text()).not.toContain('whoami');
    await press('which-account');
    expect(find('which-account')?.getAttribute('aria-expanded')).toBe('true');
    expect(text()).toContain(`'${PROGRAM}' whoami`);
    expect(find('code')).toBeNull();
    expect(told).toBe(1);
    expect(d.calls.filter(call => call === 'runtime')).toHaveLength(1);
  });

  it('AWS: the words name AWS, whose page it is', async () => {
    const d = daemon({
      flow: { ...LINK, with: 'builder-id', verificationUrl: LINKS['builder-id'] },
      spends: 'this-computer',
    });
    await show(d.api);
    expect(text()).toContain('Open AWS’s page');
    expect(text()).toContain('Check that AWS shows the same code:');
  });

  it('signed in already, but not used: one press uses it, and the wrong account can be changed', async () => {
    const d = daemon({}, { signedIn: 'yes', program: PROGRAM });
    let told = 0;
    await show(d.api, { onSignedIn: () => void told++ });
    expect(text()).toContain('Kiro is signed in on this computer already.');
    expect(text()).toContain('Which account?');
    // Nothing is told or made before the person presses.
    expect(told).toBe(0);
    expect(d.calls).toEqual(['look']);
    await press('another-way');
    expect(text()).toContain('sign out first');
    expect(text()).toContain(`'${PROGRAM}' logout`);
    expect(text()).toContain('Kiro is installed in /home/owner/.ferretry/state/kiro/downloads/kiro 3.11.1');
    await press('use');
    expect(d.calls).toContain('use this-computer');
    expect(told).toBe(1);
    expect(text()).toContain('Signed in on this computer.');
  });

  it('in use already when the page opens: said, the page above is told, and no runtime is made', async () => {
    const d = daemon({ spends: 'this-computer' }, { signedIn: 'yes', program: PROGRAM });
    let told = 0;
    await show(d.api, { onSignedIn: () => void told++ });
    expect(find('signed-in')).not.toBeNull();
    expect(told).toBe(1);
    expect(d.calls).toEqual(['look']);
  });

  it('a phone threw the page away meanwhile: the new page finds it signed in and makes the runtime, once', async () => {
    const d = daemon({ flow: { state: 'signed-in' }, spends: 'this-computer' }, { signedIn: 'yes', program: PROGRAM });
    let told = 0;
    await show(d.api, { onSignedIn: () => void told++ });
    expect(text()).toContain('Start a ferret with kiro.');
    expect(told).toBe(1);
    await settle(30);
    expect(d.calls).toEqual(['look', 'runtime']);
  });

  it('signed out at a terminal since: Kiro’s own no beats the kept end, and the three choices stand there', async () => {
    for (const flow of [
      { state: 'signed-in' as const },
      { state: 'not-in-use' as const, why: 'after-the-end' as const },
    ]) {
      const d = daemon({ flow, spends: 'this-computer' });
      await show(d.api);
      expect(find('signed-in')).toBeNull();
      expect(find('use')).toBeNull();
      expect(view?.container.querySelectorAll('[data-kiro-way]')).toHaveLength(3);
      expect(d.calls).toEqual(['look']);
      await view?.unmount();
    }
  });

  it('before the press: whose runtimes use it, and nothing about the others', async () => {
    await show(daemon().api);
    expect(text()).toContain('The runtimes on this computer’s sign-in then use this one account.');
    expect(text()).not.toContain('with a key do not start');
  });

  it('a sign-in to an own account runs: only that one runs is said, never its link; ended, it is nothing of this card', async () => {
    const d = daemon({ flow: LINK, account: 'kiro-work' });
    await show(d.api);
    expect(text()).toContain('A sign-in to another Kiro account is running');
    expect(text()).not.toContain(CODE);
    expect(view?.container.querySelectorAll('[data-kiro-way]')).toHaveLength(0);
    await view?.unmount();
    const over = daemon({ flow: { state: 'signed-in' }, account: 'kiro-work' });
    await show(over.api);
    expect(find('signed-in')).toBeNull();
    expect(view?.container.querySelectorAll('[data-kiro-way]')).toHaveLength(3);
    expect(over.calls).toEqual(['look']);
  });

  it('confirmed just as it was ended: said in full, with "Use this sign-in"', async () => {
    const d = daemon({ flow: { state: 'not-in-use', why: 'after-the-end' } }, { signedIn: 'yes', program: PROGRAM });
    await show(d.api);
    expect(text()).toContain('signed in on this computer all the same');
    expect(find('use')).not.toBeNull();
  });

  it('it failed: why, what to do, and at a terminal the line is open already', async () => {
    const d = daemon({
      flow: {
        state: 'failed',
        reason: 'Kiro changed its sign-in screen',
        remedy: 'Sign in at a terminal on this computer',
        terminal: true,
      },
    });
    await show(d.api);
    expect(find('failed')?.textContent).toBe(
      'Kiro changed its sign-in screen. Sign in at a terminal on this computer.',
    );
    expect(text()).toContain(`'${PROGRAM}' login`);
    // Signed in there meanwhile: "Look again" sees it.
    d.now.look = { signedIn: 'yes', program: PROGRAM };
    await press('look');
    expect(find('use')).not.toBeNull();
  });

  it('on another device: neither link nor code, and it can be ended', async () => {
    const d = daemon({ flow: { state: 'elsewhere', expiresAt: EXPIRES }, spends: 'this-computer' });
    let told = 0;
    await show(d.api, { onSignedIn: () => void told++ });
    expect(text()).toContain('running on another device');
    expect(view?.container.querySelector('[data-sign-in-open]')).toBeNull();
    await press('end');
    expect(d.calls).toContain('cancel');
    expect(told).toBe(0);
  });

  it('"Use a key instead" puts the setting back first, then shows the keys; with nothing to put back it only shows them', async () => {
    const d = daemon({ flow: LINK, spends: 'this-computer' });
    const seen: string[] = [];
    await show(d.api, { onUseKey: () => void seen.push(d.calls.filter(call => call !== 'look').join()) });
    await press('use-key');
    expect(seen).toEqual(['use key']);
    await view?.unmount();
    const plain = daemon();
    await show(plain.api, { onUseKey: () => void seen.push('shown') });
    await press('use-key');
    expect(plain.calls).toEqual(['look']);
    expect(seen).toEqual(['use key', 'shown']);
  });

  it('Start over goes back to the choice; a refused press says why', async () => {
    const d = daemon({ flow: LINK, spends: 'this-computer' });
    await show(d.api);
    await press('start-over');
    expect(text()).toContain('Sign in to Kiro with:');
    const refused = {
      ...d.api,
      start: async () => await Promise.reject(new Error('This device may not set this computer up.')),
    };
    await view?.unmount();
    await show(refused);
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-kiro-way="google"]'), 'Google').click(),
    );
    await settle();
    expect(find('problem')?.textContent).toBe('This device may not set this computer up.');
  });

  it('a link that ran out: the press on Open asks for a new one', async () => {
    const d = daemon({ flow: LINK, spends: 'this-computer' });
    await show(d.api, { clock: () => Date.parse('2026-12-28T19:00:00Z') });
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-sign-in-copy-link]'), 'Copy link').click(),
    );
    d.now.view = { flow: LINK, spends: 'this-computer' };
    await settle(30);
    expect(d.calls.slice(0, 3)).toEqual(['look', 'cancel', 'look']);
    expect(d.calls).toContain('start google');
  });

  it('the runtime could not be made: said, and the sign-in still stands', async () => {
    const d = daemon({}, { signedIn: 'yes', program: PROGRAM });
    d.now.runtime = new Error('Add it in Settings, Runtimes.');
    await show(d.api);
    await press('use');
    expect(text()).toContain('Signed in on this computer.');
    expect(text()).toContain('Add it in Settings, Runtimes.');
  });
});

describe('the words', () => {
  it('a line for a terminal is quoted when its path needs it', () => {
    expect(terminalLine('/opt/kiro/kiro-cli', 'login')).toBe('/opt/kiro/kiro-cli login');
    expect(terminalLine("/it's/kiro-cli", 'whoami')).toBe("'/it'\\''s/kiro-cli' whoami");
    expect(folderOf('/opt/kiro/kiro-cli')).toBe('/opt/kiro');
    expect(folderOf('/kiro-cli')).toBe('/');
  });
});

describe('the runtime of this computer’s Kiro sign-in', () => {
  const client = (
    runtimes: readonly object[],
    profiles: readonly string[],
    outcome: object = { outcome: 'executed' },
  ) => {
    const sent: { route: string; body?: unknown }[] = [];
    const call = async (route: string, options?: { body?: unknown }) => {
      sent.push({ route, ...(options?.body === undefined ? {} : { body: options.body }) });
      if (route === 'GET /v1/runtimes') return { runtimes };
      if (route === 'GET /v1/runtimes/profiles') return { profiles: profiles.map(name => ({ name })) };
      return route === 'POST /v1/runtimes/proposals' ? { id: 'p1' } : outcome;
    };
    return { client: { call } as unknown as RuntimeMaker, sent };
  };
  it('is made once, on the plain profile, through the one path runtimes are made by', async () => {
    const c = client([], []);
    expect(await ensureOwnSignInRuntime(c.client, KIRO_TOOL)).toBe('kiro');
    expect(c.sent.find(item => item.route === 'POST /v1/runtimes/proposals')?.body).toMatchObject({
      change: {
        kind: 'runtime.put',
        name: 'kiro',
        credential: 'kiro',
        harness: 'kiro',
        profile: 'plain',
        createPlainProfile: true,
        create: true,
      },
    });
    const there = client([{ name: 'my-kiro', harness: 'kiro', credential: { id: 'kiro' } }], ['plain']);
    expect(await ensureOwnSignInRuntime(there.client, KIRO_TOOL)).toBe('my-kiro');
    expect(there.sent).toHaveLength(1);
  });
  it('made by somebody else in the same second: the refusal is no news, that one is used', async () => {
    let reads = 0;
    const call = async (route: string) => {
      if (route === 'GET /v1/runtimes') {
        reads += 1;
        return { runtimes: reads === 1 ? [] : [{ name: 'kiro', harness: 'kiro', credential: { id: 'kiro' } }] };
      }
      if (route === 'GET /v1/runtimes/profiles') return { profiles: [{ name: 'plain' }] };
      throw new Error('A runtime named kiro exists.');
    };
    expect(await ensureOwnSignInRuntime({ call }, KIRO_TOOL)).toBe('kiro');
  });
  it('leaves the runtime of a key login alone and takes the next name; a refusal is thrown', async () => {
    const c = client([{ name: 'kiro', harness: 'kiro', credential: { id: 'kiro-api-key' } }], ['plain']);
    expect(await ensureOwnSignInRuntime(c.client, KIRO_TOOL)).toBe('kiro-2');
    const no = client([], ['plain'], { outcome: 'held' });
    await expect(ensureOwnSignInRuntime(no.client, KIRO_TOOL)).rejects.toThrow('could not be made');
  });
});
