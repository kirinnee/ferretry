import { afterEach, describe, expect, it } from 'bun:test';
import type { DaemonlessPorts, DaemonlessScreenProps, PairDirectInput, PairedDaemon, PairedOver } from '@ferretry/app';
import { deviceViewHarness } from '@ferretry/app/testing';
import { readWalkedSteps, WALKED_STEPS_KEY } from '@ferretry/std';
import half from '../../../app/index.ts';
import { startPage, type StartPageEnvironment } from '../../../app/features/start/start-page.tsx';
import { START_STATE_KEY, type StartStorage } from '../../../app/lib/start-state.ts';
import { MemoryDeviceKeyStore, testDeviceKeyCrypto } from '../../support/app/device-keys.ts';
import { interact, type Mounted, mount, must } from '../../support/app/dom.ts';

/**
 * ACCESS'S DAEMON-LESS `/start` STEPPER: one question at a time in the app's own step frame. The code is a FIXED FAKE; a real one is never
 * used. The Pair step is `/pair`'s own Connect page, so its exchange rides the same `pair` carriers.
 */

const FAKE_CODE = '7F3K-Q2ND';
const DAEMON = `fy_daemon_${'d'.repeat(43)}`;
const DEVICE = `fy_device_id_${'b'.repeat(22)}`;
const LINK = `https://pwa.example.test/pair#v1;url=${encodeURIComponent('https://daemon.example.test')};code=${FAKE_CODE};fp=${DAEMON}`;
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)';
const UBUNTU_UA = 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64)';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';

const answer = {
  deviceId: DEVICE,
  idleExpiryDays: 30,
  daemonId: DAEMON,
  daemonName: 'workstation',
  capabilities: ['daemon-api'],
  carriers: [{ kind: 'direct', url: 'https://daemon.example.test' }],
};

const memory = (initial: Record<string, string> = {}): StartStorage & { readonly held: Map<string, string> } => {
  const held = new Map(Object.entries(initial));
  return {
    held,
    getItem: key => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: key => void held.delete(key),
  };
};

function fakeDaemons(initial: readonly PairedDaemon[] = []) {
  let snapshot = { daemons: initial, selected: initial[0]?.daemon ?? (null as string | null) };
  const listeners = new Set<() => void>();
  const set = (next: typeof snapshot): void => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  return {
    snapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    add: (input: Record<string, unknown>) => {
      const added = { ...input, pairedAt: 1, lastSelectedAt: 1 } as unknown as PairedDaemon;
      set({ daemons: [added], selected: added.daemon });
      return added;
    },
    select: (daemon: string) => set({ ...snapshot, selected: daemon }),
    remove: (daemon: string) =>
      set({ daemons: snapshot.daemons.filter(entry => entry.daemon !== daemon), selected: null }),
  };
}

interface Rig {
  readonly Page: ReturnType<typeof startPage>;
  readonly local: ReturnType<typeof memory>;
  readonly session: ReturnType<typeof memory>;
  readonly moves: string[];
  readonly inputs: PairDirectInput[];
  readonly shared: string[];
  readonly ports: DaemonlessPorts;
  readonly environment: StartPageEnvironment;
}

let loads: string[] = [];

function setup(
  options: {
    readonly tag?: string | undefined;
    readonly userAgent?: string;
    readonly device?: 'mobile' | 'desktop';
    readonly local?: Record<string, string>;
    readonly share?: boolean;
    readonly paired?: readonly PairedDaemon[];
  } = {},
): Rig {
  const local = memory(options.local);
  const session = memory();
  const inputs: PairDirectInput[] = [];
  const shared: string[] = [];
  const store = new MemoryDeviceKeyStore();
  const ports = {
    crypto: testDeviceKeyCrypto as never,
    indexedDB: null,
    daemons: fakeDaemons(options.paired) as never,
    pairDirect: async () => {
      throw new Error('never direct-only here');
    },
    pair: async (input: PairDirectInput) => {
      inputs.push(input);
      await input.key.save(answer as never);
      return {
        kind: 'paired',
        response: answer,
        via: { kind: 'direct', address: 'https://daemon.example.test' },
      } as PairedOver;
    },
  } as unknown as DaemonlessPorts;
  const environment: StartPageEnvironment = {
    store,
    scanHost: () => null,
    defaultName: () => 'My phone',
    openDocument: href => {
      loads.push(href);
    },
    storage: () => local,
    sessionStorage: () => session,
    tag: options.tag,
    userAgent: () => options.userAgent ?? UBUNTU_UA,
    device: () => options.device ?? 'desktop',
    share: () =>
      options.share === true ? payload => void shared.push('url' in payload ? payload.url : payload.text) : undefined,
    write: () => async () => {},
  };
  return { Page: startPage(ports, environment), local, session, moves: [], inputs, shared, ports, environment };
}

const props = (href: string, moves: string[]): DaemonlessScreenProps => ({
  params: {},
  location: () => href,
  navigate: to => {
    moves.push(to);
  },
  chooseDaemon: async () => undefined,
});

let view: Mounted | null = null;
afterEach(async () => {
  loads = [];
  await view?.unmount();
  view = null;
});

const AT = (path: string): string => `https://pwa.example.test${path}`;

const open = async (rig: Rig, path: string): Promise<Mounted> => {
  const shell = deviceViewHarness({
    plugin: 'access',
    fragments: half.shell.fragments ?? [],
    screens: [{ id: 'pair', path: '/pair' }],
    href: '/pair',
  });
  view = await mount(
    <shell.Harness place="daemonless" screen="pair">
      <rig.Page {...props(AT(path), rig.moves)} />
    </shell.Harness>,
  );
  return view;
};

const button = (text: string): HTMLButtonElement =>
  must([...(view?.container.querySelectorAll('button') ?? [])].find(b => b.textContent?.includes(text)) ?? null, text);

const progressText = (): string | null =>
  view?.container.querySelector('[role=progressbar]')?.getAttribute('aria-valuetext') ?? null;

describe('step 1, Which computer', () => {
  it('asks one question: four cards with the guessed one chosen already, "I use Nix" small, Windows as one quiet line', async () => {
    const rig = setup({ userAgent: MAC_UA });
    await open(rig, '/start');
    const text = must(view, 'page').container.textContent ?? '';
    expect(text).toContain('Which computer will Ferretry run on?');
    expect(text).toContain('Your AI tools run there. It does not have to be this one.');
    for (const card of ['Mac', 'Apple chip, M1 or newer', 'Ubuntu or Debian', 'Fedora', 'Another Linux'])
      expect(text).toContain(card);
    expect(text).toContain('Windows: Ferretry does not run there yet.');
    const chosen = view?.container.querySelector('input[type=radio]:checked') as HTMLInputElement | null;
    expect(chosen?.value).toBe('mac');
    expect(view?.container.querySelector('[data-start-nix] [role=switch]')?.getAttribute('aria-checked')).toBe('false');
    expect(view?.container.querySelector('[data-start-nix]')?.textContent).toContain('I use Nix');
    // the cards are title (and line) only, so all of the step fits one phone screen; the shared cards are untouched
    expect(view?.container.querySelectorAll('.fy-cc__icon')).toHaveLength(0);
    // the words of a one-line card stand in the middle of its height: a rule on this page's own wrapper, not in the shared cards
    const wrapper = view?.container.querySelector('[data-start-cards]');
    expect(wrapper?.className).toContain('[&_[data-choice]]:justify-center');
    expect(wrapper?.querySelectorAll('.fy-cc__card')).toHaveLength(4);
    expect(progressText()).toBe('Step 1 of 3 · Computer — next: Install');
  });

  it('chooses Ubuntu or Debian for an Ubuntu browser, and keeps a pick and the Nix switch on this device', async () => {
    const rig = setup({ userAgent: UBUNTU_UA });
    await open(rig, '/start');
    expect((must(view, 'page').container.querySelector('input[type=radio]:checked') as HTMLInputElement).value).toBe(
      'debian',
    );
    await interact(() =>
      (must(view?.container.querySelector('[data-start-nix] [role=switch]'), 'the Nix switch') as HTMLElement).click(),
    );
    expect(JSON.parse(rig.local.held.get(START_STATE_KEY) ?? '')).toEqual({
      v: 1,
      step: 'computer',
      computer: 'debian',
      nix: true,
    });
    expect(progressText()).toBe('Step 1 of 4 · Computer — next: Install');
  });

  it('goes on to the install step by the bare Next, one press, at its own address', async () => {
    const rig = setup();
    await open(rig, '/start');
    await interact(() => button('Next').click());
    expect(rig.moves).toEqual(['/start?step=install']);

    expect(JSON.parse(rig.local.held.get(START_STATE_KEY) ?? '').step).toBe('install');
  });
});

describe('step 2, Install, on a computer', () => {
  it('gives Ubuntu the wget line, one command with Copy, "I\'ve run it", and what will happen (the script asks, starts, shows a code)', async () => {
    const rig = setup({ tag: 'v5.0.1', userAgent: UBUNTU_UA });
    await open(rig, '/start?step=install');
    const text = must(view, 'page').container.textContent ?? '';
    expect(text).toContain('Install it on your Ubuntu or Debian computer');
    expect(text).toContain('Open a terminal there and paste this line.');
    // one thing that is always true: a browser cannot tell whether this is that computer
    expect(text).not.toContain('this computer');
    expect(text).not.toContain('that computer');
    expect(text).toContain(
      'wget -nv -O- https://github.com/kirinnee/ferretry/releases/download/v5.0.1/install.sh | VERSION=v5.0.1 sh',
    );
    expect(text).toContain('It asks before it adds anything, starts Ferretry and shows a code. Keep it open.');
    expect(text).toContain('The code works for 2 minutes and once; a new one: fy pair.');
    expect(view?.container.querySelectorAll('pre')).toHaveLength(1);
    expect(button("I've run it")).toBeDefined();
    // no Start step with the script: Computer, Install, Pair
    expect(progressText()).toBe('Step 2 of 3 · Install — next: Pair');
    await interact(() => button("I've run it").click());
    expect(rig.moves).toEqual(['/start?step=pair']);
  });

  it('says the same for another kind than this browser runs on, and for a Windows browser: never "this computer"', async () => {
    const rig = setup({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'install', computer: 'fedora', nix: false }) },
    });
    await open(rig, '/start?step=install');
    const text = must(view, 'page').container.textContent ?? '';
    expect(text).toContain('Install it on your Fedora computer');
    expect(text).toContain('Open a terminal there and paste this line.');
    expect(text).not.toContain('this computer');
    expect(text).toContain('curl -fsSL --connect-timeout 30 --max-time 600');
  });

  it('gives a Mac on a release the cask and a Start step; on the preview the script and no Start step', async () => {
    const release = setup({ tag: 'v5.0.1', userAgent: MAC_UA });
    await open(release, '/start?step=install');
    expect(view?.container.textContent).toContain('brew install --cask kirinnee/ferretry/ferretry@5');
    expect(view?.container.textContent).toContain('Install it on your Mac');
    expect(view?.container.textContent).toContain('It installs Ferretry. The next step starts it.');
    expect(progressText()).toBe('Step 2 of 4 · Install — next: Start');
    await view?.unmount();

    const preview = setup({ tag: undefined, userAgent: MAC_UA });
    await open(preview, '/start?step=install');
    expect(view?.container.textContent).toContain('CHANNEL=preview bash');
    expect(view?.container.textContent).not.toContain('brew');
    expect(progressText()).toBe('Step 2 of 3 · Install — next: Pair');
  });

  it('keeps "Something wrong?" closed, short, with the fetching program first and only the entries that are true for the line', async () => {
    const trouble = async (options: Parameters<typeof setup>[0]) => {
      const rig = setup(options);
      await open(rig, '/start?step=install');
      const details = must(view?.container.querySelector('details[data-start-trouble]'), 'the troubleshooting');
      expect(details.hasAttribute('open')).toBe(false);
      expect(details.querySelector('summary')?.textContent).toBe('Something wrong?');
      expect(details.querySelectorAll('li').length).toBeLessThanOrEqual(4);
      expect(details.textContent).toContain("That is your computer's own. Ferretry never sees it.");
      expect(details.textContent).toContain('fy: command not found');
      const text = details.textContent ?? '';
      await view?.unmount();
      return text;
    };
    // Ubuntu or Debian fetch with wget; the others with curl; the Mac's quarantine entry only where the line is the script
    expect(await trouble({ tag: 'v5.0.1', userAgent: UBUNTU_UA })).toContain('wget: command not found');
    const ubuntu = await trouble({ tag: 'v5.0.1', userAgent: UBUNTU_UA });
    expect(ubuntu).toContain('sudo apt install wget');
    expect(ubuntu).not.toContain('curl: command not found');
    expect(ubuntu).not.toContain('xattr');
    const fedora = await trouble({
      tag: 'v5.0.1',
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'install', computer: 'fedora', nix: false }) },
    });
    expect(fedora).toContain('curl: command not found');
    expect(fedora).not.toContain('wget');
    // the cask clears the quarantine by itself, and fetches nothing
    const cask = await trouble({ tag: 'v5.0.1', userAgent: MAC_UA });
    expect(cask).not.toContain('xattr');
    expect(cask).not.toContain('curl: command not found');
    // the preview gives a Mac the script: it fetches with curl and the quarantine entry applies
    const script = await trouble({ tag: undefined, userAgent: MAC_UA });
    expect(script).toContain('curl: command not found');
    expect(script).toContain('xattr -d com.apple.quarantine "$(command -v fy)"');
    // a Nix line needs neither program
    const nix = await trouble({
      tag: 'v5.0.1',
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'install', computer: 'debian', nix: true }) },
    });
    expect(nix).not.toContain('wget');
    expect(nix).not.toContain('curl');
  });
});

describe('step 2, Install, on a phone', () => {
  it('shows the short address large, the line only as the second way, and what comes: a QR code to scan back here', async () => {
    const rig = setup({
      tag: 'v5.0.1',
      userAgent: IPHONE_UA,
      device: 'mobile',
      share: true,
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'install', computer: 'debian', nix: false }) },
    });
    await open(rig, '/start?step=install');
    const text = must(view, 'page').container.textContent ?? '';
    expect(text).toContain('Install it on your Ubuntu or Debian computer');
    expect(text).toContain('On that computer, open:');
    expect(text).not.toContain('Open this address there');
    expect(view?.container.querySelector('[data-start-address]')?.textContent).toBe('pwa.example.test/start');
    expect(text).not.toContain('https://pwa.example.test/start');
    expect(text).toContain('It shows the one line to paste.');
    expect(text).toContain('Or send yourself the line');
    expect(text).toContain('It ends with a QR code. Then come back here and scan it.');
    const line = view?.container.querySelector('[data-start-line]')?.textContent ?? '';
    expect(line).toBe(
      'wget -nv -O- https://github.com/kirinnee/ferretry/releases/download/v5.0.1/install.sh | VERSION=v5.0.1 sh',
    );
    // The line wraps: never cut off, never a sideways scroll.
    expect(view?.container.querySelector('[data-start-line]')?.className).toContain('whitespace-pre-wrap');
    expect(view?.container.querySelector('[data-start-line]')?.className).toContain('break-words');
    expect(button('I see the code')).toBeDefined();
    // the line sits in a quiet box of its own, with its own framed button in the box's row
    const box = view?.container.querySelector('[data-start-line-box]');
    expect(box?.contains(view?.container.querySelector('[data-start-line]') ?? null)).toBe(true);
    expect(box?.querySelector('[data-start-share="line"]')?.textContent).toBe('Share the line');
    expect(view?.container.querySelector('[data-start-share="address"]')?.textContent).toBe('Share the address');
    // this phone really kept the step, so the page says so, once
    expect(text).toContain('You can close this page. This phone keeps your step.');
  });

  it('leaves the "phone keeps your step" sentence out when the step could not be kept', async () => {
    const rig = setup({
      tag: 'v5.0.1',
      device: 'mobile',
      share: true,
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'install', computer: 'debian', nix: false }) },
    });
    // a store that refuses every write: private windows of some browsers, or a full one
    const refusing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => {},
    };
    await open(
      { ...rig, Page: startPage(rig.ports, { ...rig.environment, storage: () => refusing }) },
      '/start?step=install',
    );
    const text = must(view, 'page').container.textContent ?? '';
    expect(text).toContain('Install it on your Ubuntu or Debian computer');
    expect(text).not.toContain('keeps your step');
    expect(view?.container.querySelector('[data-start-kept]')).toBeNull();
  });

  it("shares only the plain install line with the phone's own Share, or offers Copy where there is no Share", async () => {
    const withShare = setup({
      tag: 'v5.0.1',
      device: 'mobile',
      share: true,
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'install', computer: 'fedora', nix: false }) },
    });
    await open(withShare, '/start?step=install');
    await interact(() => button('Share the line').click());
    expect(withShare.shared).toHaveLength(1);
    expect(withShare.shared[0]).toMatch(/^curl -fsSL .* \| VERSION=v5\.0\.1 bash$/u);
    // the address is shared as the page's own origin and /start over https: no ?step, nothing else
    await interact(() => button('Share the address').click());
    expect(withShare.shared).toHaveLength(2);
    expect(withShare.shared[1]).toBe('https://pwa.example.test/start');
    await view?.unmount();

    const without = setup({
      tag: 'v5.0.1',
      device: 'mobile',
      share: false,
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'install', computer: 'fedora', nix: false }) },
    });
    await open(without, '/start?step=install');
    expect([...(view?.container.querySelectorAll('button') ?? [])].some(b => b.textContent?.includes('Share'))).toBe(
      false,
    );
    // Copy, for both, as the ordinary framed button
    expect(button('Copy the line')).toBeDefined();
    expect(button('Copy the address')).toBeDefined();
  });
});

describe('step 3, Start (only for Homebrew and Nix)', () => {
  it('gives fy setup alone, on a computer with Copy and on a phone as the line to type, no Share', async () => {
    const rig = setup({ tag: 'v5.0.1', userAgent: MAC_UA });
    await open(rig, '/start?step=start');
    expect(view?.container.textContent).toContain('Start Ferretry');
    expect(view?.container.querySelector('pre')?.textContent).toBe('fy setup');
    expect(progressText()).toBe('Step 3 of 4 · Start — next: Pair');
    await view?.unmount();

    const phone = setup({ tag: 'v5.0.1', userAgent: IPHONE_UA, device: 'mobile', share: true });
    await open(phone, '/start?step=start');
    expect(view?.container.querySelector('[data-start-line]')?.textContent).toBe('fy setup');
    expect(view?.container.querySelector('[data-start-share]')).toBeNull();
  });

  it('is not a step of Ubuntu: its address falls back to the first step', async () => {
    const rig = setup({ tag: 'v5.0.1', userAgent: UBUNTU_UA });
    await open(rig, '/start?step=start');
    expect(view?.container.textContent).toContain('Which computer will Ferretry run on?');
  });
});

describe('where the stepper is', () => {
  it('keeps the step and the computer for the next visit, from this device, never a code or an address', async () => {
    const rig = setup({
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'install', computer: 'fedora', nix: false }) },
    });
    await open(rig, '/start');
    expect(view?.container.textContent).toContain('Install it on your Fedora computer');
    expect(progressText()).toBe('Step 2 of 3 · Install — next: Pair');
  });

  it('lets the address win over the kept step (a reload, the browser Back), and an unreadable store is step 1', async () => {
    const rig = setup({
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'install', computer: 'fedora', nix: false }) },
    });
    await open(rig, '/start?step=computer');
    expect(view?.container.textContent).toContain('Which computer will Ferretry run on?');
    await view?.unmount();
    const damaged = setup({ local: { [START_STATE_KEY]: '{oops' } });
    await open(damaged, '/start?step=nowhere');
    expect(view?.container.textContent).toContain('Which computer will Ferretry run on?');
  });

  it("writes the kept step when the browser's Back moves the step, so a reload at the bare /start does not jump forward again", async () => {
    const rig = setup({
      tag: 'v5.0.1',
      userAgent: UBUNTU_UA,
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'install', computer: 'debian', nix: false }) },
    });
    let address = AT('/start?step=install');
    const Page = rig.Page;
    const shell = deviceViewHarness({
      plugin: 'access',
      fragments: half.shell.fragments ?? [],
      screens: [{ id: 'pair', path: '/pair' }],
      href: '/pair',
    });
    view = await mount(
      <shell.Harness place="daemonless" screen="pair">
        <Page {...props(address, rig.moves)} location={() => address} />
      </shell.Harness>,
    );
    expect(JSON.parse(rig.local.held.get(START_STATE_KEY) ?? '').step).toBe('install');
    address = AT('/start');
    await interact(() => window.dispatchEvent(new Event('popstate')));
    expect(JSON.parse(rig.local.held.get(START_STATE_KEY) ?? '').step).toBe('computer');
    expect(view?.container.textContent).toContain('Which computer will Ferretry run on?');
  });

  it('goes one step back by its Back, which is the previous step', async () => {
    const rig = setup({ tag: 'v5.0.1', userAgent: UBUNTU_UA });
    await open(rig, '/start?step=install');
    await interact(() => (must(view?.container.querySelector('[data-step-back]'), 'Back') as HTMLElement).click());
    expect(rig.moves).toEqual(['/start']);
  });

  it('has no Back on step 1 on a cold visit, and a Close back to the machine for a person who already has one', async () => {
    const cold = setup();
    await open(cold, '/start');
    expect(view?.container.querySelector('[data-step-back]')).toBeNull();
    await view?.unmount();

    const paired = {
      daemon: DAEMON,
      address: 'https://daemon.example.test',
      deviceId: DEVICE,
      name: 'workstation',
      pairedAt: 1,
      lastSelectedAt: 1,
    } as unknown as PairedDaemon;
    const has = setup({ paired: [paired] });
    await open(has, '/start');
    const close = must(view?.container.querySelector('[data-step-back]'), 'Close') as HTMLElement;
    expect(close.getAttribute('aria-label')).toBe('Close');
    await interact(() => close.click());
    expect(has.moves).toEqual([`/d/${encodeURIComponent(DAEMON)}`]);
  });
});

describe('step 4, Pair', () => {
  it("is the Connect page's own paste field and scanner with the stepper's bar and troubleshooting", async () => {
    const rig = setup({ tag: 'v5.0.1', userAgent: UBUNTU_UA });
    await open(rig, '/start?step=pair');
    const text = must(view, 'page').container.textContent ?? '';
    expect(text).toContain('Paste the link from that terminal');
    expect(text).toContain('The link works for 2 minutes and once.');
    expect(text).not.toContain('Paste the link it printed.');
    expect(view?.container.querySelector('input[aria-label="Pairing link"]')).not.toBeNull();
    expect(progressText()).toBe('Step 3 of 3 · Pair');
    const details = must(view?.container.querySelector('details[data-start-trouble]'), 'the troubleshooting');
    expect(details.textContent).toContain('fy pair');
    expect(details.textContent).toContain('Is that computer on and online?');
    // no second install teaching on this page
    expect(view?.container.querySelector('[data-pair-install]')).toBeNull();
  });

  it('on a phone says "Scan the code from that terminal"', async () => {
    const rig = setup({ device: 'mobile', userAgent: IPHONE_UA });
    await open(rig, '/start?step=pair');
    expect(view?.container.textContent).toContain('Scan the code from that terminal');
  });

  it('after a pairing records the steps walked for the setup flow, clears the kept step and leaves no code in storage', async () => {
    const rig = setup({
      tag: 'v5.0.1',
      userAgent: UBUNTU_UA,
      local: { [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'pair', computer: 'debian', nix: false }) },
    });
    await open(rig, '/start?step=pair');
    const input = must(
      view?.container.querySelector('input[aria-label="Pairing link"]'),
      'the paste field',
    ) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, LINK);
    await interact(() => input.dispatchEvent(new Event('input', { bubbles: true })));
    await interact(() => button('Continue').click());
    await interact(() => button('Connect').click());
    await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
    expect(rig.inputs).toHaveLength(1);
    expect(rig.inputs[0]).toMatchObject({ code: FAKE_CODE });
    expect(rig.local.held.has(START_STATE_KEY)).toBe(false);
    expect(rig.session.held.get(WALKED_STEPS_KEY)).not.toContain(FAKE_CODE);
    expect(readWalkedSteps(rig.session)).toEqual(['Computer', 'Install', 'Pair']);
    for (const value of [...rig.local.held.values(), ...rig.session.held.values()])
      expect(value).not.toContain(FAKE_CODE);
    expect(loads.at(-1)).toBe(`/d/${DAEMON}`);
    expect(view?.container.innerHTML).not.toContain(FAKE_CODE);
  });
});
