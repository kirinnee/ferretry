import { BannerQueue, BannerQueueProvider, NeedsBoard, useNeedsTotal } from '@ferretry/app';
import type { Instant } from '@ferretry/std';
import { describe, expect, it } from 'bun:test';
import type { PasskeysView } from '../../../../../contract/index.ts';
import type { ReactTestRenderer } from 'react-test-renderer';
import should from 'should';
import { PasskeyNudge } from '../../../../../app/features/settings/passkey-nudge.tsx';
import { daemonConnection } from '../../../../../app/shell-grants.ts';
import type { NudgeStorage } from '../../../../../app/lib/passkey-panel.ts';
import type { StepUpClient } from '../../../../../app/lib/step-up-client.ts';
import { mount, must } from '../../../../support/app/dom.ts';
import { render, run, runAsync } from '../../../../support/app/react.ts';

const connection = daemonConnection({
  daemonId: 'daemon-alpha',
  baseUrl: 'https://alpha.example.test',
  deviceId: 'alpha-token',
});
const view = (over: Partial<PasskeysView> = {}): PasskeysView => ({
  passkeys: [],
  registration: 'first-window',
  ...over,
});

const answering = (answer: unknown, calls: string[] = []): (() => Promise<StepUpClient>) => {
  const client = {
    request: async (path: string) => {
      calls.push(path);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as StepUpClient;
  return async () => client;
};

const memory = (seed: Record<string, string> = {}): NudgeStorage & { readonly values: Map<string, string> } => {
  const values = new Map(Object.entries(seed));
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) };
};

const throwing: NudgeStorage = {
  getItem: () => {
    throw new Error('denied');
  },
  setItem: () => {
    throw new Error('denied');
  },
};

const mountNudge = async (
  create: () => Promise<StepUpClient>,
  storage: NudgeStorage | undefined,
  opened: string[] = [],
  now?: () => number,
): Promise<ReactTestRenderer> => {
  let renderer: ReactTestRenderer | undefined;
  await runAsync(async () => {
    renderer = render(
      <PasskeyNudge
        connection={connection}
        createClient={create}
        storage={() => storage}
        {...(now === undefined ? {} : { now })}
        onOpenSecurity={() => opened.push('security')}
        origin={() => 'https://app.example.test'}
      />,
    );
  });
  return must(renderer, 'the rendered nudge');
};

const marked = (surface: ReactTestRenderer, marker: string) =>
  surface.root.findAll(node => typeof node.type === 'string' && node.props[marker] !== undefined);

describe('PasskeyNudge', () => {
  it('P130 shows one line when this device has no passkey and one can be added, and reads once', async () => {
    // Arrange
    const calls: string[] = [];

    // Act
    const nudge = await mountNudge(answering(view(), calls), memory());

    // Assert
    should(marked(nudge, 'data-passkey-nudge')).have.length(1);
    should(calls).eql(['/v1/passkeys']);
    run(() => nudge.unmount());
  });

  it("says nothing at another address than the machine takes passkeys at, and the usual line at the machine's own", async () => {
    const other = await mountNudge(answering(view({ appOrigin: 'https://elsewhere.example.test' })), memory());
    should(marked(other, 'data-passkey-nudge')).be.empty();
    run(() => other.unmount());
    const own = await mountNudge(answering(view({ appOrigin: 'https://app.example.test' })), memory());
    should(marked(own, 'data-passkey-nudge')).have.length(1);
    run(() => own.unmount());
  });

  it('is a line, not a banner: it does not wait for the banner queue, and claims no turn in it', async () => {
    // Arrange
    const queue = new BannerQueue(() => undefined);
    const release = queue.claim('daemon-alpha', 'unlock');
    let nudge: ReactTestRenderer | undefined;
    await runAsync(async () => {
      nudge = render(
        <BannerQueueProvider value={queue}>
          <PasskeyNudge
            connection={connection}
            createClient={answering(view())}
            storage={() => memory()}
            onOpenSecurity={() => undefined}
            origin={() => 'https://app.example.test'}
          />
        </BannerQueueProvider>,
      );
    });
    const mounted = must(nudge, 'the rendered nudge');

    // Assert: the machine's unlock keeps the turn; the nudge is a line on the first page and speaks all the same.
    should(marked(mounted, 'data-passkey-nudge')).have.length(1);
    should(queue.current('daemon-alpha')).eql('unlock');
    release();
    run(() => mounted.unmount());
  });

  it('reads quietly: a nudge nobody asked for must not open a "Confirm it\'s you" prompt', async () => {
    // Arrange
    const inits: unknown[] = [];
    const client = {
      request: async (_path: string, _schema: unknown, init?: unknown) => {
        inits.push(init);
        return view();
      },
    } as unknown as StepUpClient;

    // Act
    const nudge = await mountNudge(async () => client, memory());

    // Assert
    should(inits).eql([{ method: 'GET', quiet: true }]);
    run(() => nudge.unmount());
  });

  it('says how many minutes the window has left, rounded up, and nothing of the kind when the machine named no end', async () => {
    // Arrange
    const now = () => Date.parse('2026-11-17T10:00:00.000Z');
    const closing = view({ registrationClosesAt: '2026-11-17T10:06:01.000Z' as Instant });

    // Act
    const timed = await mountNudge(answering(closing), memory(), [], now);
    const untimed = await mountNudge(answering(view()), memory(), [], now);

    // Assert
    should(JSON.stringify(timed.toJSON())).containEql('The window to add one has 7 minutes left');
    should(JSON.stringify(untimed.toJSON())).not.containEql('minutes left');
    run(() => timed.unmount());
    run(() => untimed.unmount());
  });

  it('points at Settings → Security and opens it', async () => {
    // Arrange
    const opened: string[] = [];
    const nudge = await mountNudge(answering(view()), memory(), opened);

    // Act
    await runAsync(async () => marked(nudge, 'data-passkey-nudge-open')[0]?.props.onClick());

    // Assert
    should(opened).eql(['security']);
    // The one action is named plainly; the way to Settings is the button's, not a sentence to read.
    should(JSON.stringify(nudge.toJSON())).containEql('Add a passkey for this device');
    should(JSON.stringify(nudge.toJSON())).containEql('Not now');
    should(JSON.stringify(nudge.toJSON())).not.containEql('Devices & access');
    run(() => nudge.unmount());
  });

  it('stays quiet when a passkey already exists', async () => {
    // Arrange / Act
    const nudge = await mountNudge(
      answering(
        view({
          passkeys: [
            { id: 'QUJD', origin: 'https://a.example.test', createdAt: '2025-12-20T18:22:00.000Z' as Instant },
          ],
        }),
      ),
      memory(),
    );

    // Assert
    should(marked(nudge, 'data-passkey-nudge')).be.empty();
    run(() => nudge.unmount());
  });

  it('stays quiet when adding one would be refused', async () => {
    // Arrange / Act
    const nudge = await mountNudge(answering(view({ registration: 'closed' })), memory());

    // Assert
    should(marked(nudge, 'data-passkey-nudge')).be.empty();
    run(() => nudge.unmount());
  });

  it('stays quiet when the machine cannot answer or answers something else', async () => {
    // Arrange / Act
    const failed = await mountNudge(answering(new Error('offline')), memory());
    const garbled = await mountNudge(answering('nonsense'), memory());
    const noClient = await mountNudge(async () => {
      throw new Error('no carrier');
    }, memory());

    // Assert
    for (const nudge of [failed, garbled, noClient]) {
      should(marked(nudge, 'data-passkey-nudge')).be.empty();
      run(() => nudge.unmount());
    }
  });

  it('stays dismissed for a machine that was dismissed, without asking the machine', async () => {
    // Arrange
    const calls: string[] = [];

    // Act
    const nudge = await mountNudge(
      answering(view(), calls),
      memory({ 'fy-passkey-nudge-dismissed-v1:daemon-alpha': '1' }),
    );

    // Assert
    should(marked(nudge, 'data-passkey-nudge')).be.empty();
    should(calls).be.empty();
    run(() => nudge.unmount());
  });

  it('remembers a dismissal for this machine only', async () => {
    // Arrange
    const storage = memory();
    const nudge = await mountNudge(answering(view()), storage);

    // Act
    await runAsync(async () => marked(nudge, 'data-passkey-nudge-dismiss')[0]?.props.onClick());

    // Assert
    should(marked(nudge, 'data-passkey-nudge')).be.empty();
    should([...storage.values.keys()]).eql(['fy-passkey-nudge-dismissed-v1:daemon-alpha']);
    run(() => nudge.unmount());
  });

  it('renders and dismisses for this load when storage throws, or does not exist', async () => {
    // Arrange / Act
    const refusing = await mountNudge(answering(view()), throwing);
    const absent = await mountNudge(answering(view()), undefined);

    // Assert
    should(marked(refusing, 'data-passkey-nudge')).have.length(1);
    should(marked(absent, 'data-passkey-nudge')).have.length(1);
    await runAsync(async () => marked(refusing, 'data-passkey-nudge-dismiss')[0]?.props.onClick());
    should(marked(refusing, 'data-passkey-nudge')).be.empty();
    run(() => refusing.unmount());
    run(() => absent.unmount());
  });

  it('ignores an answer that lands after unmount', async () => {
    // Arrange
    let release: (client: StepUpClient) => void = () => undefined;
    const nudge = await mountNudge(() => new Promise(resolve => (release = resolve)), memory());

    // Act
    run(() => nudge.unmount());
    await runAsync(async () => release(await answering(view())()));

    // Assert
    should(nudge.toJSON()).be.null();
  });

  it('uses the browser storage and the app’s client pool by default, and stays quiet without a pool', async () => {
    // Arrange / Act — outside a provider the pool refuses.
    const mounted = await mount(<PasskeyNudge connection={connection} onOpenSecurity={() => undefined} />);

    // Assert
    expect(mounted.container.querySelector('[data-passkey-nudge]')).toBeNull();
    await mounted.unmount();
  });
});

describe('PasskeyNudge on the first page', () => {
  function Count() {
    const { count, reading, failed } = useNeedsTotal();
    return (
      <>
        <p data-count>{reading ? 'reading' : String(count)}</p>
        <p data-failed>{failed.join(',')}</p>
      </>
    );
  }
  const failedOf = (mounted: Awaited<ReturnType<typeof mount>>): string | null | undefined =>
    mounted.container.querySelector('[data-failed]')?.textContent;
  const counted = async (create: () => Promise<StepUpClient>, storage: NudgeStorage, passkeysSkipped = false) => {
    const mounted = await mount(
      <NeedsBoard>
        <Count />
        <PasskeyNudge
          connection={connection}
          createClient={create}
          onOpenSecurity={() => undefined}
          passkeysSkipped={passkeysSkipped}
          storage={() => storage}
        />
      </NeedsBoard>,
    );
    await interactSettled();
    return mounted;
  };
  const interactSettled = async (): Promise<void> =>
    runAsync(async () => new Promise(resolve => setTimeout(resolve, 10)));
  const said = (mounted: Awaited<ReturnType<typeof mount>>): string | null | undefined =>
    mounted.container.querySelector('[data-count]')?.textContent;

  it('says it is reading until the machine has answered, never a number first', async () => {
    const mounted = await mount(
      <NeedsBoard>
        <Count />
        <PasskeyNudge
          connection={connection}
          createClient={() => new Promise(() => undefined)}
          onOpenSecurity={() => undefined}
          passkeysSkipped={false}
          storage={() => memory()}
        />
      </NeedsBoard>,
    );
    expect(said(mounted)).toBe('reading');
    await mounted.unmount();
  });

  it('counts one when a passkey can be added, none when dismissed, closed or skipped', async () => {
    const some = await counted(answering(view()), memory());
    expect(said(some)).toBe('1');
    expect(some.container.querySelector('.fy-need')?.textContent).toContain('Add a passkey for this device');
    await some.unmount();
    const dismissed = await counted(answering(view()), memory({ 'fy-passkey-nudge-dismissed-v1:daemon-alpha': '1' }));
    expect(said(dismissed)).toBe('0');
    await dismissed.unmount();
    const closed = await counted(answering(view({ registration: 'closed' })), memory());
    expect(said(closed)).toBe('0');
    await closed.unmount();
    const skipped = await counted(answering(view()), memory(), true);
    expect(said(skipped)).toBe('0');
    await skipped.unmount();
  });

  it('says it could not check passkeys when the machine could not be asked', async () => {
    const failed = await counted(answering(new Error('offline')), memory());
    expect(failedOf(failed)).toBe('passkeys');
    expect(failed.container.querySelector('.fy-need')).toBeNull();
    await failed.unmount();
  });

  it('answers none, with no failure, when the machine REFUSES this device the read', async () => {
    const refused = await counted(answering(Object.assign(new Error('not granted'), { status: 403 })), memory());
    expect(said(refused)).toBe('0');
    expect(failedOf(refused)).toBe('');
    await refused.unmount();
    const unlock = await counted(answering(Object.assign(new Error('unlock'), { code: 'unlock_required' })), memory());
    expect(failedOf(unlock)).toBe('');
    await unlock.unmount();
  });

  it('draws "Not now" as the quiet button, with no X', async () => {
    const mounted = await counted(answering(view()), memory());
    const buttons = [...mounted.container.querySelectorAll('.fy-need button')];
    expect(buttons.map(button => button.textContent)).toEqual(['Add', 'Not now']);
    expect(buttons[1]?.getAttribute('data-variant')).toBe('quiet');
    expect(
      mounted.container.querySelector('.fy-need svg[data-lucide="x"], [aria-label="Dismiss this reminder"]'),
    ).toBeNull();
    await mounted.unmount();
  });
});
