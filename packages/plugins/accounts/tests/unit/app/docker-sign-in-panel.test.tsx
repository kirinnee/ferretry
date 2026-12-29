/**
 * DOCKER SIGN-IN ON THE ACCOUNTS SCREEN (W3-3a2): off by default, the real risk said in one plain line beside the switch,
 * Linux only said too, the switch disabled where it cannot work, a turn-on that waits for the owner leaves it off and says
 * so, a refused change leaves the switch where it was, and nothing is written until the switch is tapped.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { interact, noteClientDaemon } from '@ferretry/app/testing';
import { DOCKER_SIGN_IN_WORDS } from '../../../contract/docker-sign-in.ts';
import { DockerSignInPanel, dockerSignInFailure } from '../../../app/features/accounts/docker-sign-in-panel.tsx';
import { type Mounted, mount, must } from '../../support/app/dom.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { type Call, fakeClient } from '../../support/app/fake-client.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

class Refused extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

const FOUND = {
  found: true,
  path: '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-docker-29.9.1/libexec/docker/docker',
} as const;
const draw = async (
  given: { enabled: boolean; supported: boolean; program?: unknown },
  put?: (call: Call) => unknown,
) => {
  const read = { program: FOUND, ...given };
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts/docker-sign-in') return read;
    if (call.route === 'PUT /v1/accounts/docker-sign-in')
      return (
        put?.(call) ?? {
          enabled: (call.body as { enabled: boolean }).enabled,
          supported: read.supported,
          program: read.program,
        }
      );
    throw new Error(`no answer for ${call.route}`);
  });
  noteClientDaemon(fake.client, 'docker-machine');
  const view = await mount(<DockerSignInPanel client={fake.client} />);
  mounted.push(view);
  await settle();
  const box = (): HTMLButtonElement =>
    must(view.container.querySelector<HTMLButtonElement>('[data-accounts-docker-sign-in-switch]'), 'the switch');
  const text = (selector: string): string | null => view.container.querySelector(selector)?.textContent ?? null;
  const classes = (selector: string): string => view.container.querySelector(selector)?.className ?? '';
  return { view, fake, read, box, text, classes, puts: () => fake.calls.filter(call => call.method === 'PUT') };
};

describe('the docker sign-in switch', () => {
  it('reads off by default, says the real risk and Linux only, and writes nothing until tapped', async () => {
    const shown = await draw({ enabled: false, supported: true });
    expect(shown.box().getAttribute('aria-checked')).toBe('false');
    expect(shown.box().disabled).toBe(false);
    expect(shown.text('[data-accounts-docker-sign-in-limit]')).toBe(
      'Another program running as your user could catch the login while docker signs in.',
    );
    expect(shown.text('[data-accounts-docker-sign-in-linux]')).toBe(DOCKER_SIGN_IN_WORDS.linuxOnly);
    expect(shown.text('[data-accounts-docker-sign-in-settings]')).toBe(
      'Some dockers add settings of their own (the Nix package does). Ferretry gives those no login.',
    );
    expect(shown.text('[data-accounts-docker-sign-in-time]')).toBe('A push or pull is stopped after 4 minutes.');
    expect(shown.puts()).toEqual([]);
  });
  it('shows which docker would be used, by path, found without starting anything', async () => {
    const shown = await draw({ enabled: false, supported: true });
    expect(shown.text('[data-accounts-docker-sign-in-program]')).toBe(`Docker used: ${FOUND.path}`);
    // A long Nix store path wraps inside the card instead of running past it (the picture test was dropped for the browser-test cap).
    expect(shown.classes('[data-accounts-docker-sign-in-program]')).toContain('break-words');
    expect(shown.classes('[data-accounts-docker-sign-in-program]')).toContain('min-w-0');
  });
  it('says so, in plain words, when no docker can be used', async () => {
    const shown = await draw({
      enabled: false,
      supported: true,
      program: { found: false, why: 'The plain docker client in this Nix package cannot be trusted, so nothing ran.' },
    });
    expect(shown.text('[data-accounts-docker-sign-in-program]')).toBe(
      'Docker used: none. The plain docker client in this Nix package cannot be trusted, so nothing ran.',
    );
  });
  it('is a switch with a 44 px target, described by both lines', async () => {
    const shown = await draw({ enabled: false, supported: true });
    expect(shown.box().getAttribute('role')).toBe('switch');
    expect(shown.box().getAttribute('aria-describedby')).toBe(
      'docker-sign-in-limit docker-sign-in-linux docker-sign-in-settings docker-sign-in-program docker-sign-in-time',
    );
    expect(shown.box().className).toContain('min-h-[44px]');
  });
  it('is disabled on a machine that is not Linux, with the Linux-only sentence beside it, and sends nothing', async () => {
    const shown = await draw({ enabled: false, supported: false });
    expect(shown.box().disabled).toBe(true);
    expect(shown.text('[data-accounts-docker-sign-in-linux]')).toContain('Linux only for now');
    await click(shown.box());
    expect(shown.puts()).toEqual([]);
  });
  it('turns it off at once: one PUT with exactly { enabled: false }', async () => {
    const shown = await draw({ enabled: true, supported: true });
    expect(shown.box().getAttribute('aria-checked')).toBe('true');
    await click(shown.box());
    await settle();
    expect(shown.puts().map(call => call.body)).toEqual([{ enabled: false }]);
    expect(shown.box().getAttribute('aria-checked')).toBe('false');
  });
  it('asks to turn it on, and a turn-on the owner must confirm leaves it off and says it waits', async () => {
    const shown = await draw({ enabled: false, supported: true }, () => {
      throw new Refused('waits for the owner', 'held_for_owner');
    });
    await click(shown.box());
    await settle();
    expect(shown.puts().map(call => call.body)).toEqual([{ enabled: true }]);
    expect(shown.box().getAttribute('aria-checked')).toBe('false');
    expect(shown.text('[data-accounts-docker-sign-in-note]')).toBe(DOCKER_SIGN_IN_WORDS.waiting);
    // One Decide opens its Request; once it is allowed the note goes and the switch is read again.
    await interact(() => publishHeldFiles('docker-machine', new Map([['accounts.yaml', 'A3']])));
    expect(shown.view.container.querySelectorAll('[data-held-decide]')).toHaveLength(1);
    await click(must(shown.view.container.querySelector<HTMLButtonElement>('[data-held-decide-button]'), 'Decide'));
    expect(requestOpens.take('docker-machine')).toBe('A3');
    shown.read.enabled = true;
    await interact(() => publishHeldFiles('docker-machine', new Map()));
    await settle();
    expect(shown.text('[data-accounts-docker-sign-in-note]')).toBeNull();
    expect(shown.box().getAttribute('aria-checked')).toBe('true');
    await interact(() => publishHeldFiles('docker-machine', undefined));
  });
  it('a device that may not change it keeps what it saw and says so in fixed words, never an echo', async () => {
    const shown = await draw({ enabled: false, supported: true }, () => {
      throw new Refused('SECRET-DETAIL', 'grant_denied', 403);
    });
    await click(shown.box());
    await settle();
    expect(shown.box().getAttribute('aria-checked')).toBe('false');
    const said = shown.text('[data-accounts-docker-sign-in-note]') ?? '';
    expect(said).not.toContain('SECRET-DETAIL');
    expect(said.length).toBeGreaterThan(0);
  });
  it('says it could not be read when the daemon will not answer, and offers nothing to change', async () => {
    const fake = fakeClient(() => {
      throw new Error('down');
    });
    const view = await mount(<DockerSignInPanel client={fake.client} />);
    mounted.push(view);
    await settle();
    const box = must(
      view.container.querySelector<HTMLButtonElement>('[data-accounts-docker-sign-in-switch]'),
      'switch',
    );
    expect(box.disabled).toBe(true);
    expect(view.container.querySelector('[data-accounts-docker-sign-in-note]')?.textContent).toContain(
      'Could not read',
    );
  });
});

describe('what a failed change says', () => {
  it('a held turn-on waits, a Mac is told so, anything else says nothing changed', () => {
    expect(dockerSignInFailure({ code: 'held_for_owner' })).toEqual({
      held: true,
      words: DOCKER_SIGN_IN_WORDS.waiting,
    });
    expect(dockerSignInFailure({ code: 'linux_only' })).toEqual({
      held: false,
      words: DOCKER_SIGN_IN_WORDS.refusedLinuxOnly,
    });
    expect(dockerSignInFailure(new Error('x')).words).toContain('Nothing changed');
    expect(dockerSignInFailure(null).held).toBe(false);
  });
});
