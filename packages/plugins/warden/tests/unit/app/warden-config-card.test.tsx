import { describe, expect, it } from 'bun:test';
import type { SpeedupsView } from '../../../app/lib/speedups.ts';
import type { WardenConfig, WardenConfigPatch, WardenConfigView } from '../../../app/wire.ts';
import { type ComponentProps, useState } from 'react';
import type { ReactTestRenderer } from 'react-test-renderer';

import {
  jevKeyStatus,
  type WardenConfigDeps,
  WardenConfigCard,
  WardenConfigSurface,
} from '../../../app/features/warden/warden-config-card.tsx';
import type { WardenClient } from '../../../app/lib/warden-client.ts';
import type { WardenClientFactory } from '../../../app/lib/warden-client-context.tsx';
import type { PickerAccount } from '../../../app/lib/account-picker.ts';
import { daemonConnection } from '../../../app/lib/machine.ts';
import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { render, run, runAsync } from '@ferretry/app/testing';
import { SelectBox } from '@ferretry/app/ui';
import { wardenConfig, wardenFailover, wardenStatus } from '../../support/app/warden.ts';
import { fakeWardenClient } from '../../support/app/clients.ts';
import { configChangeHarness } from '../../support/app/config-changes.ts';
import { pickerAccount } from '../../support/app/pickers.ts';

const connection = (id: string) => daemonConnection({ daemonId: id });

const view = (config: WardenConfig = wardenConfig(), warnings: string[] = []): WardenConfigView => ({
  config,
  accounts: config.accounts,
  warnings,
});

const speedups = (set: boolean, vault: SpeedupsView['vault'] = 'ok'): SpeedupsView => ({
  vault,
  providers: [
    {
      provider: 'jev',
      label: 'Jev',
      purpose: 'Triage.',
      costNote: 'Cheap.',
      privacyNote: 'A summary.',
      keyUrl: 'https://keys.example.test/',
      testNote: 'One decision.',
      secretName: 'JEV_API_KEY',
      set,
      testStale: false,
    },
  ],
});

/** The rendered tree as text, plus the options of every SelectBox: a closed select box draws only its chosen label, and its list is its props. */
const json = (renderer: ReactTestRenderer): string =>
  JSON.stringify(renderer.toJSON()) +
  JSON.stringify(renderer.root.findAllByType(SelectBox).map(box => box.props.options));

const button = (renderer: ReactTestRenderer, label: string) => {
  const found = renderer.root.findAll(node => node.type === 'button' && node.children.join('') === label)[0];
  if (found === undefined) throw new Error(`no ${label} button`);
  return found;
};

const settle = async (): Promise<void> => {
  await runAsync(async () => {
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
  });
};

/** A config whose next state the test can drive by setting one field. */
const turnOff = (renderer: ReactTestRenderer): void => {
  run(() => renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.onChange({ target: { checked: false } }));
};

describe('jevKeyStatus', () => {
  it('should never call an unread or damaged store "missing"', () => {
    // Arrange + Act + Assert
    expect(jevKeyStatus(null)).toEqual({ state: 'unknown' });
    expect(jevKeyStatus({ vault: 'ok', providers: [] })).toEqual({ state: 'unknown' });
    expect(jevKeyStatus(speedups(false, 'damaged'))).toEqual({
      state: 'unknown',
      keyUrl: 'https://keys.example.test/',
    });
    expect(jevKeyStatus(speedups(true))).toEqual({ state: 'set', keyUrl: 'https://keys.example.test/' });
    expect(jevKeyStatus(speedups(false))).toEqual({ state: 'missing', keyUrl: 'https://keys.example.test/' });
  });
});

describe('WardenConfigCard', () => {
  function Harness({
    base,
    saves,
    saving,
    error,
    saved,
  }: {
    readonly base: WardenConfigView;
    readonly saves: WardenConfigPatch[];
    readonly saving?: boolean;
    readonly error?: string | null;
    readonly saved?: boolean;
  }) {
    const [draft, setDraft] = useState(base.config);
    return (
      <WardenConfigCard
        view={base}
        draft={draft}
        onChange={setDraft}
        jevKey={{ state: 'set' }}
        onSave={patch => saves.push(patch)}
        {...(saving === undefined ? {} : { saving })}
        {...(error === undefined ? {} : { error })}
        {...(saved === undefined ? {} : { saved })}
      />
    );
  }

  it('should save only what changed, and discard back to the daemon’s settings', () => {
    // Arrange
    const saves: WardenConfigPatch[] = [];
    const renderer = render(<Harness base={view()} saves={saves} />);
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(true);
    expect(button(renderer, 'Discard changes').props.disabled).toBe(true);

    // Act
    turnOff(renderer);
    run(() => button(renderer, 'Save Warden settings').props.onClick());
    run(() => button(renderer, 'Discard changes').props.onClick());

    // Assert
    expect(saves).toEqual([{ enabled: false }]);
    expect(renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.checked).toBe(true);
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(true);
    run(() => renderer.unmount());
  });

  it('should refuse to save settings with an error in them', () => {
    // Arrange
    const renderer = render(
      <Harness base={view(wardenConfig({ layers: { jev: false, llm: true }, maxAssignedWardens: 9 }))} saves={[]} />,
    );

    // Act
    turnOff(renderer);

    // Assert
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(true);
    run(() => renderer.unmount());
  });

  it('should show saving, the saved note, an error and the daemon’s warnings verbatim', () => {
    // Arrange + Act
    const saving = render(<Harness base={view()} saves={[]} saving />);
    turnOff(saving);
    const saved = render(<Harness base={view(wardenConfig(), ['Loosened: confirm on the host.'])} saves={[]} saved />);
    const failed = render(<Harness base={view()} saves={[]} saved error="save refused" />);

    // Assert
    expect(json(saving)).toContain('Saving…');
    expect(button(saving, 'Discard changes').props.disabled).toBe(true);
    expect(json(saved)).toContain('Saved — in effect now.');
    expect(json(saved)).toContain('Loosened: confirm on the host.');
    expect(json(failed)).toContain('save refused');
    expect(json(failed)).not.toContain('Saved — in effect now.');
    for (const renderer of [saving, saved, failed]) run(() => renderer.unmount());
  });
});

type Client = WardenClient;

const client = (overrides: Partial<Client> = {}): Client =>
  fakeWardenClient({
    config: async () => view(wardenConfig({ layers: { jev: false, llm: true } })),
    status: async () =>
      wardenStatus({ failover: wardenFailover({ accounts: [{ agent: 'codex-default', eligible: true }] }) }),
    updateConfig: async patch => view(wardenConfig({ ...patch } as Partial<WardenConfig>)),
    ...overrides,
  });

/** What the surface reads from the shell: no Jev key, no runtimes, and a machine that never moves. */
const quiet = (overrides: Partial<WardenConfigDeps> = {}): WardenConfigDeps => ({
  speedups: async () => speedups(false),
  catalog: async () => ({ accounts: [] }),
  pending: async () => false,
  useConfigChange: () => undefined,
  ...overrides,
});
const QUIET = quiet();
const Surface = (props: ComponentProps<typeof WardenConfigSurface>) => <WardenConfigSurface deps={QUIET} {...props} />;

describe('WardenConfigSurface', () => {
  it("should read the runtimes too, so the model field can list the chosen login's catalog", async () => {
    // Arrange — the shell answers the runtime list as well as the speed-ups
    const reading = client();
    let catalogReads = 0;
    const reads = quiet({
      catalog: async () => {
        catalogReads += 1;
        return { accounts: [] };
      },
    });

    // Act
    const renderer = render(<Surface connection={connection('a')} createClient={async () => reading} deps={reads} />);
    await settle();

    // Assert — it read the catalog and still renders the settings with an empty runtime list
    expect(catalogReads).toBe(1);
    expect(json(renderer)).toContain('codex-default');
    run(() => renderer.unmount());
  });

  it('should load the settings, the key status and the logins the daemon knows', async () => {
    // Arrange + Act
    const renderer = render(<Surface connection={connection('a')} createClient={async () => client()} />);
    await settle();

    // Assert
    expect(json(renderer)).toContain('codex-default');
    const link = renderer.root.findAll(node => node.type === 'a' && node.props.href === '/d/a/settings/voice/speedups');
    expect(link).toHaveLength(0);
    run(() => renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.onChange({ target: { checked: false } }));
    run(() => renderer.unmount());
  });

  it('should link the missing Jev key to Speed-ups through the router', async () => {
    // Arrange
    const navigated: string[] = [];
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({ config: async () => view(wardenConfig({ layers: { jev: true, llm: true } })) })
        }
        onNavigate={to => navigated.push(to)}
      />,
    );
    await settle();

    // Act
    const link = renderer.root.find(node => node.type === 'a' && node.props.href === '/d/a/settings/voice/speedups');
    run(() => link.props.onClick({ button: 0, preventDefault: () => {} }));

    // Assert
    expect(json(renderer)).toContain('needs Jev key');
    expect(navigated).toEqual([link.props.href]);
    run(() => renderer.unmount());
  });

  it('should call the key unknown and offer no logins when those reads fail', async () => {
    // Arrange + Act
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            config: async () => view(wardenConfig({ layers: { jev: true, llm: true } })),
            status: async () => Promise.reject(new Error('no status')),
          })
        }
        deps={quiet({ speedups: async () => Promise.reject(new Error('no speedups')) })}
      />,
    );
    await settle();

    // Assert
    expect(json(renderer)).toContain('key status unknown');
    expect(json(renderer)).not.toContain('codex-default');
    run(() => renderer.unmount());
  });

  it('should hide an unreadable daemon by default and say so in Settings', async () => {
    // Arrange
    const failing: WardenClientFactory = async () => Promise.reject(new Error('older daemon'));

    // Act
    const hidden = render(<Surface connection={connection('a')} createClient={failing} />);
    const message = render(<Surface connection={connection('a')} createClient={failing} unavailable="message" />);
    await settle();

    // Assert
    expect(hidden.toJSON()).toBeNull();
    expect(json(message)).toContain('Warden settings unavailable');
    for (const renderer of [hidden, message]) run(() => renderer.unmount());
  });

  it('should say what it is waiting for in Settings instead of drawing nothing while the read is pending', async () => {
    // Arrange — a read that has not answered yet (e.g. a passkey confirmation is still open)
    const pending: WardenClientFactory = () => new Promise<WardenClient>(() => undefined);

    // Act
    const hidden = render(<Surface connection={connection('a')} createClient={pending} />);
    const message = render(<Surface connection={connection('a')} createClient={pending} unavailable="message" />);
    await settle();

    // Assert — the default draws nothing (a panel that is absent); Settings and the setup step say they are waiting
    expect(hidden.toJSON()).toBeNull();
    expect(json(message)).toContain('Reading the Warden');
    expect(json(message)).toContain('confirm');
    for (const renderer of [hidden, message]) run(() => renderer.unmount());
  });

  it("should drop a late answer instead of showing another daemon's settings", async () => {
    // Arrange
    let releaseA: ((value: WardenConfigView) => void) | undefined;
    const lateA = new Promise<WardenConfigView>(resolve => {
      releaseA = resolve;
    });
    const createClient: WardenClientFactory = async active =>
      active.daemonId === 'a'
        ? client({ config: () => lateA })
        : client({
            config: async () =>
              view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-beta' }] })),
          });
    const renderer = render(<Surface connection={connection('a')} createClient={createClient} />);

    // Act
    run(() => renderer.update(<Surface connection={connection('b')} createClient={createClient} />));
    await settle();
    await runAsync(async () => {
      releaseA?.(view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-alpha' }] })));
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(json(renderer)).toContain('claude-auto-beta');
    expect(json(renderer)).not.toContain('claude-auto-alpha');
    run(() => renderer.unmount());
  });

  it('should save the change, then edit from the daemon’s answer', async () => {
    // Arrange
    const patches: WardenConfigPatch[] = [];
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            updateConfig: async patch => {
              patches.push(patch);
              return view(wardenConfig({ enabled: false }), ['Noted.']);
            },
          })
        }
      />,
    );
    await settle();

    // Act
    turnOff(renderer);
    await runAsync(async () => {
      button(renderer, 'Save Warden settings').props.onClick();
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(patches).toEqual([{ enabled: false }]);
    expect(json(renderer)).toContain('Saved — in effect now.');
    expect(json(renderer)).toContain('Noted.');
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(true);
    run(() => renderer.unmount());
  });

  it('should show a refused save and keep the draft', async () => {
    // Arrange
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () => client({ updateConfig: async () => Promise.reject('save refused') })}
      />,
    );
    await settle();

    // Act
    turnOff(renderer);
    await runAsync(async () => {
      button(renderer, 'Save Warden settings').props.onClick();
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(json(renderer)).toContain('save refused');
    expect(renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.checked).toBe(false);
    run(() => renderer.unmount());
  });

  it('should keep a save that lands after a daemon switch away from the new daemon', async () => {
    // Arrange
    let finish: ((value: WardenConfigView) => void) | undefined;
    const createClient: WardenClientFactory = async active =>
      active.daemonId === 'a'
        ? client({
            updateConfig: () =>
              new Promise<WardenConfigView>(resolve => {
                finish = resolve;
              }),
          })
        : client({
            config: async () =>
              view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-beta' }] })),
          });
    const renderer = render(<Surface connection={connection('a')} createClient={createClient} />);
    await settle();
    turnOff(renderer);
    run(() => button(renderer, 'Save Warden settings').props.onClick());

    // Act
    run(() => renderer.update(<Surface connection={connection('b')} createClient={createClient} />));
    await settle();
    await runAsync(async () => {
      finish?.(view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-alpha' }] })));
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(json(renderer)).toContain('claude-auto-beta');
    expect(json(renderer)).not.toContain('claude-auto-alpha');
    expect(json(renderer)).not.toContain('Saved — in effect now.');
    run(() => renderer.unmount());
  });

  it('should not show a refusal from the daemon the reader left', async () => {
    // Arrange
    let refuse: ((reason: Error) => void) | undefined;
    const createClient: WardenClientFactory = async active =>
      active.daemonId === 'a'
        ? client({
            updateConfig: () =>
              new Promise<WardenConfigView>((_, reject) => {
                refuse = reject;
              }),
          })
        : client();
    const renderer = render(<Surface connection={connection('a')} createClient={createClient} />);
    await settle();
    turnOff(renderer);
    run(() => button(renderer, 'Save Warden settings').props.onClick());

    // Act
    run(() => renderer.update(<Surface connection={connection('b')} createClient={createClient} />));
    await settle();
    await runAsync(async () => {
      refuse?.(new Error('daemon a refused'));
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(json(renderer)).not.toContain('daemon a refused');
    run(() => renderer.unmount());
  });

  describe('when the machine says its configuration moved', () => {
    const switchOf = (renderer: ReactTestRenderer) => renderer.root.findByProps({ 'aria-label': 'Warden on' });

    /** A daemon whose Warden settings and Jev key a test changes between reads, counting the reads. */
    const changing = (first: WardenConfigView) => {
      const state = { view: first, keyed: false, reads: 0, failNext: false };
      const make = (): Client =>
        client({
          config: async () => {
            state.reads += 1;
            if (state.reads > 1 && state.failNext) throw new Error('unreachable');
            return state.view;
          },
        });
      const depsOf = (harness: ReturnType<typeof configChangeHarness>): WardenConfigDeps =>
        quiet({ speedups: async () => speedups(state.keyed), useConfigChange: harness.useConfigChange });
      return { state, make, depsOf };
    };

    it('should follow another device’s change, and a Jev key added in Speed-ups, when the draft is untouched', async () => {
      // Arrange
      const daemon = changing(view(wardenConfig({ enabled: true, layers: { jev: true, llm: true } })));
      const harness = configChangeHarness(connection('a').daemonId);
      const renderer = render(
        <Surface connection={connection('a')} createClient={async () => daemon.make()} deps={daemon.depsOf(harness)} />,
      );
      await settle();
      expect(switchOf(renderer).props.checked).toBe(true);
      expect(json(renderer)).toContain('needs Jev key');

      // Act
      daemon.state.view = view(wardenConfig({ enabled: false, layers: { jev: true, llm: true } }), [
        'Edited on the host.',
      ]);
      daemon.state.keyed = true;
      await harness.move(['speedups']);
      await settle();

      // Assert
      expect(daemon.state.reads).toBe(2);
      expect(switchOf(renderer).props.checked).toBe(false);
      expect(json(renderer)).toContain('Edited on the host.');
      expect(json(renderer)).not.toContain('needs Jev key');
      expect(button(renderer, 'Discard changes').props.disabled).toBe(true);
      run(() => renderer.unmount());
    });

    it('should read again for a Warden move too, and keep an edit the reader has not saved', async () => {
      // Arrange
      const daemon = changing(view(wardenConfig({ enabled: true })));
      const harness = configChangeHarness(connection('a').daemonId);
      const renderer = render(
        <Surface connection={connection('a')} createClient={async () => daemon.make()} deps={daemon.depsOf(harness)} />,
      );
      await settle();
      turnOff(renderer);

      // Act
      daemon.state.view = view(wardenConfig({ enabled: true, layers: { jev: false, llm: true } }), [
        'Loosened elsewhere.',
      ]);
      await harness.move(['warden']);
      await settle();

      // Assert
      expect(daemon.state.reads).toBe(2);
      expect(json(renderer)).toContain('Loosened elsewhere.');
      expect(switchOf(renderer).props.checked).toBe(false);
      expect(button(renderer, 'Save Warden settings').props.disabled).toBe(false);
      run(() => button(renderer, 'Discard changes').props.onClick());
      expect(switchOf(renderer).props.checked).toBe(true);
      run(() => renderer.unmount());
    });

    it('should keep what is on screen when the read after a move fails', async () => {
      // Arrange
      const daemon = changing(view(wardenConfig({ enabled: true })));
      const harness = configChangeHarness(connection('a').daemonId);
      const renderer = render(
        <Surface connection={connection('a')} createClient={async () => daemon.make()} deps={daemon.depsOf(harness)} />,
      );
      await settle();
      daemon.state.failNext = true;

      // Act
      await harness.move(['warden']);
      await settle();

      // Assert
      expect(daemon.state.reads).toBe(2);
      expect(switchOf(renderer).props.checked).toBe(true);
      expect(json(renderer)).not.toContain('Warden settings unavailable');
      run(() => renderer.unmount());
    });

    it('should pick up a runtime made while the page is open: its login, no longer "not set"', async () => {
      // Arrange: a machine with no runtime, so no login is set.
      const notSet: WardenConfigView = {
        config: wardenConfig({ layers: { jev: false, llm: true }, accounts: [] }),
        accounts: [],
        warnings: [],
        login: { source: 'not_set', unknown: [], available: [] },
      };
      const daemon = changing(notSet);
      const harness = configChangeHarness(connection('a').daemonId);
      const renderer = render(
        <Surface connection={connection('a')} createClient={async () => daemon.make()} deps={daemon.depsOf(harness)} />,
      );
      await settle();
      expect(json(renderer)).toContain('Not set — choose a login');

      // Act: a runtime is created elsewhere and becomes the machine default.
      daemon.state.view = {
        ...notSet,
        accounts: [{ agent: 'first' }],
        login: { source: 'machine_default', unknown: [], available: ['first'] },
      };
      await harness.move(['runtimes']);
      await settle();

      // Assert
      expect(json(renderer)).toContain('Machine default — first');
      expect(json(renderer)).not.toContain('Not set — choose a login');
      run(() => renderer.unmount());
    });

    it('should relabel the logins from the runtimes the machine now reports after a runtimes move', async () => {
      // Arrange: the first read sees no runtime, so a login is named by its wrapper alone.
      const state = { accounts: [] as PickerAccount[] };
      const harness = configChangeHarness(connection('a').daemonId);
      const renderer = render(
        <Surface
          connection={connection('a')}
          createClient={async () => client()}
          deps={quiet({
            catalog: async () => ({ accounts: state.accounts }),
            useConfigChange: harness.useConfigChange,
          })}
        />,
      );
      await settle();
      expect(json(renderer)).not.toContain('Claude main');

      // Act: a runtime for that login is added elsewhere.
      state.accounts = [pickerAccount({ wrapper: 'claude-default', displayName: 'Claude main' })];
      await harness.move(['runtimes']);
      await settle();

      // Assert
      expect(json(renderer)).toContain('Claude main');
      run(() => renderer.unmount());
    });

    it('should not read for a kind the card does not show', async () => {
      // Arrange
      const daemon = changing(view());
      const harness = configChangeHarness(connection('a').daemonId);
      const renderer = render(
        <Surface connection={connection('a')} createClient={async () => daemon.make()} deps={daemon.depsOf(harness)} />,
      );
      await settle();

      // Act
      await harness.move(['voice']);
      await settle();

      // Assert
      expect(daemon.state.reads).toBe(1);
      run(() => renderer.unmount());
    });

    it('should read once more, after the first read, for a move that landed before it answered', async () => {
      // Arrange
      let answer: ((value: WardenConfigView) => void) | undefined;
      let reads = 0;
      const harness = configChangeHarness(connection('a').daemonId);
      const renderer = render(
        <Surface
          connection={connection('a')}
          createClient={async () =>
            client({
              config: () => {
                reads += 1;
                return new Promise<WardenConfigView>(resolve => {
                  answer = resolve;
                });
              },
            })
          }
          deps={quiet({ useConfigChange: harness.useConfigChange })}
        />,
      );
      await settle();

      // Act
      await harness.move(['warden']);
      await settle();
      await runAsync(async () => {
        answer?.(view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-late' }] })));
        await Promise.resolve();
      });
      await settle();

      // Assert
      expect(reads).toBe(2);
      expect(json(renderer)).toContain('claude-auto-late');
      run(() => renderer.unmount());
    });

    it('should not read the daemon the reader left when the new one is already moved', async () => {
      // Arrange
      const a = changing(
        view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-alpha' }] })),
      );
      const harness = configChangeHarness(connection('a').daemonId);
      // Another machine moved before the reader switched to it: nothing is read for the one just left.
      const createClient: WardenClientFactory = async active =>
        active.daemonId === 'a'
          ? a.make()
          : client({
              config: async () =>
                view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-beta' }] })),
            });
      const renderer = render(
        <Surface
          connection={connection('a')}
          createClient={createClient}
          deps={quiet({ useConfigChange: harness.useConfigChange })}
        />,
      );
      await settle();

      // Act
      run(() =>
        renderer.update(
          <Surface
            connection={connection('b')}
            createClient={createClient}
            deps={quiet({ useConfigChange: harness.useConfigChange })}
          />,
        ),
      );
      await settle();

      // Assert
      expect(a.state.reads).toBe(1);
      expect(json(renderer)).toContain('claude-auto-beta');
      expect(json(renderer)).not.toContain('claude-auto-alpha');
      run(() => renderer.unmount());
    });

    it('should drop a re-read answered after the reader switched daemon, loaded or not', async () => {
      // Arrange
      let late: ((value: WardenConfigView) => void) | undefined;
      let readsOfA = 0;
      let releaseB: ((value: WardenConfigView) => void) | undefined;
      const beta = view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-beta' }] }));
      const harness = configChangeHarness(connection('a').daemonId);
      const createClient: WardenClientFactory = async active =>
        active.daemonId === 'a'
          ? client({
              config: () => {
                readsOfA += 1;
                return readsOfA === 1
                  ? Promise.resolve(
                      view(
                        wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-alpha' }] }),
                      ),
                    )
                  : new Promise<WardenConfigView>(resolve => {
                      late = resolve;
                    });
              },
            })
          : client({
              config: () =>
                new Promise<WardenConfigView>(resolve => {
                  releaseB = resolve;
                }),
            });
      const renderer = render(
        <Surface
          connection={connection('a')}
          createClient={createClient}
          deps={quiet({ useConfigChange: harness.useConfigChange })}
        />,
      );
      await settle();
      await harness.move(['warden']);
      await settle();
      expect(readsOfA).toBe(2);

      // Act
      run(() =>
        renderer.update(
          <Surface
            connection={connection('b')}
            createClient={createClient}
            deps={quiet({ useConfigChange: harness.useConfigChange })}
          />,
        ),
      );
      await settle();
      await runAsync(async () => {
        late?.(view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-stale' }] })));
        await Promise.resolve();
      });
      await settle();
      const whileLoading = json(renderer);
      await runAsync(async () => {
        releaseB?.(beta);
        await Promise.resolve();
      });
      await settle();

      // Assert
      expect(whileLoading).not.toContain('claude-auto-stale');
      expect(json(renderer)).toContain('claude-auto-beta');
      expect(json(renderer)).not.toContain('claude-auto-stale');
      run(() => renderer.unmount());
    });
  });
});

describe('the investigation login the daemon resolved', () => {
  it('should offer every login the machine has, and say the order runs on the machine default', async () => {
    // Arrange
    const resolved: WardenConfigView = {
      config: wardenConfig({ layers: { jev: false, llm: true }, accounts: [] }),
      accounts: [{ agent: 'claude-default' }],
      warnings: [],
      login: { source: 'machine_default', unknown: [], available: ['claude-default', 'claude-spare'] },
    };

    // Act
    const renderer = render(
      <Surface connection={connection('a')} createClient={async () => client({ config: async () => resolved })} />,
    );
    await settle();

    // Assert
    expect(json(renderer)).toContain('Machine default — claude-default');
    expect(json(renderer)).toContain('claude-spare');
    expect(json(renderer)).not.toContain('codex-default');
    run(() => renderer.unmount());
  });

  it('should name an unknown login and leave it chosen until the owner picks another', () => {
    // Arrange
    const legacy: WardenConfigView = {
      config: wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'legacy-wrapper' }] }),
      accounts: [{ agent: 'legacy-wrapper' }],
      warnings: [],
      login: { source: 'configured', unknown: ['legacy-wrapper'], available: ['claude-default'] },
    };

    // Act
    const renderer = render(
      <WardenConfigCard
        view={legacy}
        draft={legacy.config}
        onChange={() => {}}
        jevKey={{ state: 'set' }}
        onSave={() => {}}
      />,
    );

    // Assert
    expect(json(renderer)).toContain('Unknown login ‘');
    expect(json(renderer)).toContain('legacy-wrapper');
    run(() => renderer.unmount());
  });
});

describe('c58-22 the Jev key warden.yaml does or does not name', () => {
  const jevOn = wardenConfig({ layers: { jev: true, llm: false } });
  const unnamed = (): WardenConfigView => ({ ...view(jevOn), jevKey: 'not_named' });
  const stored = quiet({ speedups: async () => speedups(true) });

  it('should call a stored key "not named" until warden.yaml names it, and read an older daemon as before', () => {
    // Arrange + Act + Assert
    const keyUrl = 'https://keys.example.test/';
    expect(jevKeyStatus(speedups(true), 'not_named')).toEqual({ state: 'not_named', keyUrl });
    expect(jevKeyStatus(speedups(true), 'named')).toEqual({ state: 'set', keyUrl });
    expect(jevKeyStatus(speedups(true))).toEqual({ state: 'set', keyUrl });
    // no key stored: it is missing whatever warden.yaml says, so the owner adds it in Speed-ups first
    expect(jevKeyStatus(speedups(false), 'not_named')).toEqual({ state: 'missing', keyUrl });
    expect(jevKeyStatus('off', 'not_named')).toEqual({ state: 'off' });
  });

  it('should show that the key is not named, and offer "Use stored key" that names it and turns the card to set', async () => {
    // Arrange
    let named = 0;
    const renderer = render(
      <Surface
        connection={connection('a')}
        deps={stored}
        createClient={async () =>
          client({
            config: async () => unnamed(),
            nameJevKey: async () => {
              named += 1;
              return { ...view(jevOn), jevKey: 'named' };
            },
          })
        }
      />,
    );
    await settle();
    expect(json(renderer)).toContain('key not named');
    expect(json(renderer)).toContain('A Jev key is stored, but the Warden is not told to use it.');
    expect(json(renderer)).not.toContain('key set');

    // Act
    await runAsync(async () => {
      button(renderer, 'Use stored key').props.onClick();
      await Promise.resolve();
    });
    await settle();

    // Assert — one call, no value anywhere on the card, and the card now reads set
    expect(named).toBe(1);
    expect(json(renderer)).toContain('key set');
    expect(json(renderer)).not.toContain('key not named');
    expect(json(renderer)).not.toContain('Use stored key');
    expect(json(renderer)).not.toContain('JEV_API_KEY');
    run(() => renderer.unmount());
  });

  it('should keep "not named" and show what waits for the owner when the daemon holds the naming', async () => {
    // Arrange
    const sentence = 'names the secret JEV_API_KEY, which only the owner may add to a configuration';
    const renderer = render(
      <Surface
        connection={connection('a')}
        deps={stored}
        createClient={async () =>
          client({
            config: async () => unnamed(),
            nameJevKey: async () => ({ ...unnamed(), held: [sentence] }),
          })
        }
      />,
    );
    await settle();

    // Act
    await runAsync(async () => {
      button(renderer, 'Use stored key').props.onClick();
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(json(renderer)).toContain(`Held for your approval: ${sentence}`);
    expect(json(renderer)).toContain('key not named');
    run(() => renderer.unmount());
  });

  it('should show a refusal and keep the button when naming fails', async () => {
    // Arrange
    const renderer = render(
      <Surface
        connection={connection('a')}
        deps={stored}
        createClient={async () =>
          client({ config: async () => unnamed(), nameJevKey: async () => Promise.reject(new Error('not allowed')) })
        }
      />,
    );
    await settle();

    // Act
    await runAsync(async () => {
      button(renderer, 'Use stored key').props.onClick();
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(json(renderer)).toContain('not allowed');
    expect(json(renderer)).toContain('key not named');
    expect(button(renderer, 'Use stored key').props.disabled).toBe(false);
    run(() => renderer.unmount());
  });

  it('should let Dismiss take away the refusal of Use stored key, where nothing is unsaved', async () => {
    const renderer = render(
      <Surface
        connection={connection('a')}
        deps={stored}
        createClient={async () =>
          client({ config: async () => unnamed(), nameJevKey: async () => Promise.reject(new Error('not allowed')) })
        }
      />,
    );
    await settle();
    await runAsync(async () => {
      button(renderer, 'Use stored key').props.onClick();
      await Promise.resolve();
    });
    await settle();
    expect(json(renderer)).toContain('not allowed');
    expect(button(renderer, 'Dismiss').props.disabled).toBe(false);
    run(() => button(renderer, 'Dismiss').props.onClick());
    expect(json(renderer)).not.toContain('not allowed');
    run(() => renderer.unmount());
  });

  it('should not leave the button busy when the machine is switched while the key is being named', async () => {
    // Arrange — naming on machine a never answers until after the switch
    let finish: ((value: Awaited<ReturnType<WardenClient['nameJevKey']>>) => void) | undefined;
    const createClient: WardenClientFactory = async active =>
      active.daemonId === 'a'
        ? client({
            config: async () => unnamed(),
            nameJevKey: () =>
              new Promise(resolve => {
                finish = resolve;
              }),
          })
        : client({ config: async () => unnamed() });
    const renderer = render(<Surface connection={connection('a')} deps={stored} createClient={createClient} />);
    await settle();
    await runAsync(async () => {
      button(renderer, 'Use stored key').props.onClick();
      await Promise.resolve();
    });
    expect(button(renderer, 'Using stored key…').props.disabled).toBe(true);

    // Act — switch to b, then a's answer arrives
    run(() => renderer.update(<Surface connection={connection('b')} deps={stored} createClient={createClient} />));
    await settle();
    await runAsync(async () => {
      finish?.({ ...unnamed(), jevKey: 'named' } as Awaited<ReturnType<WardenClient['nameJevKey']>>);
      await Promise.resolve();
    });
    await settle();

    // Assert — machine b offers the button, not busy
    expect(button(renderer, 'Use stored key').props.disabled).toBe(false);
    run(() => renderer.unmount());
  });
  it('should drop an answer, or a refusal, that lands after the reader moved to another daemon', async () => {
    // Arrange
    let finish: ((value: WardenConfigView) => void) | undefined;
    let refuse: ((reason: Error) => void) | undefined;
    const createClient: WardenClientFactory = async active =>
      active.daemonId === 'a'
        ? client({
            config: async () => unnamed(),
            nameJevKey: () =>
              new Promise<WardenConfigView>((resolve, reject) => {
                finish = resolve;
                refuse = reject;
              }),
          })
        : client();
    for (const settleLate of ['answer', 'refusal'] as const) {
      const renderer = render(<Surface connection={connection('a')} createClient={createClient} deps={stored} />);
      await settle();
      run(() => button(renderer, 'Use stored key').props.onClick());

      // Act
      run(() => renderer.update(<Surface connection={connection('b')} createClient={createClient} deps={stored} />));
      await settle();
      await runAsync(async () => {
        if (settleLate === 'answer') finish?.({ ...view(jevOn), jevKey: 'named', warnings: ['from daemon a'] });
        else refuse?.(new Error('daemon a refused'));
        await Promise.resolve();
      });
      await settle();

      // Assert
      expect(json(renderer)).not.toContain('from daemon a');
      expect(json(renderer)).not.toContain('daemon a refused');
      run(() => renderer.unmount());
    }
  });

  it('should show the action as in flight, and offer none without a handler', () => {
    // Arrange + Act
    const common = { view: unnamed(), draft: jevOn, onChange: () => {}, onSave: () => {} };
    const naming = render(
      <WardenConfigCard {...common} jevKey={{ state: 'not_named' }} onUseStoredKey={() => {}} namingKey />,
    );
    const bare = render(<WardenConfigCard {...common} jevKey={{ state: 'not_named' }} />);

    // Assert
    expect(button(naming, 'Using stored key…').props.disabled).toBe(true);
    expect(json(bare)).toContain('key not named');
    expect(json(bare)).not.toContain('Use stored key');
    for (const renderer of [naming, bare]) run(() => renderer.unmount());
  });
});

describe('the Warden save bar, when a change waits for the owner', () => {
  const WAITS = 'Saved for your approval, not applied.';
  const LINE = 'A change to these settings waits for your OK. Until then the old settings stay in effect.';
  const NOW = 'Saved — in effect now.';
  const LOOSEN = 'Turns on: the Warden may stop background jobs by itself.';

  /** Opens the surface on daemon `a`, turns Warden off, saves, and returns the renderer once the daemon has answered. */
  const saveWith = async (answer: WardenConfigView, deps: WardenConfigDeps = QUIET): Promise<ReactTestRenderer> => {
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () => client({ updateConfig: async () => answer })}
        deps={deps}
      />,
    );
    await settle();
    turnOff(renderer);
    await runAsync(async () => {
      button(renderer, 'Save Warden settings').props.onClick();
      await Promise.resolve();
    });
    await settle();
    return renderer;
  };

  it('should say the whole change waits, and send nobody to Settings › Files, when the save only loosened', async () => {
    // Arrange + Act
    const renderer = await saveWith({ ...view(), held: [LOOSEN] }, quiet({ pending: async () => true }));

    // Assert
    expect(json(renderer)).toContain(WAITS);
    expect(json(renderer)).not.toContain(NOW);
    expect(json(renderer)).not.toContain('/d/a/settings/kernel/files');
    expect(json(renderer)).toContain(LINE);
    expect(json(renderer)).toContain(`Held for your approval: ${LOOSEN}`);
    run(() => renderer.unmount());
  });

  it('should say it is in effect, with no link, when the save only tightened', async () => {
    // Arrange + Act
    const renderer = await saveWith(view(wardenConfig({ enabled: false })));

    // Assert
    expect(json(renderer)).toContain(NOW);
    expect(json(renderer)).not.toContain(WAITS);
    expect(json(renderer)).not.toContain('/d/a/settings/kernel/files');
    expect(json(renderer)).not.toContain(LINE);
    run(() => renderer.unmount());
  });

  it('should say the whole change waits when one save loosened one thing and tightened another', async () => {
    // Arrange + Act — the daemon holds the whole patch and names only what loosens
    const renderer = await saveWith({ ...view(), held: [LOOSEN] }, quiet({ pending: async () => true }));

    // Assert
    expect(json(renderer)).toContain(WAITS);
    expect(json(renderer)).not.toContain(NOW);
    run(() => renderer.unmount());
  });

  it('should not claim this save waits when an older edit waits beside a save that is in effect', async () => {
    // Arrange + Act — the daemon answers no `held` for THIS save; the older edit is only a warning
    const renderer = await saveWith(
      view(wardenConfig({ enabled: false }), ['An older change still waits in warden.yaml.']),
      quiet({ pending: async () => true }),
    );

    // Assert
    expect(json(renderer)).toContain(NOW);
    expect(json(renderer)).not.toContain(WAITS);
    expect(json(renderer)).toContain('An older change still waits in warden.yaml.');
    expect(json(renderer)).toContain(LINE);
    run(() => renderer.unmount());
  });

  it('should drop the waiting words as soon as the next edit is made', async () => {
    // Arrange
    const renderer = await saveWith({ ...view(), held: [LOOSEN] }, quiet({ pending: async () => true }));
    expect(json(renderer)).toContain(WAITS);

    // Act
    run(() => renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.onChange({ target: { checked: false } }));

    // Assert
    expect(json(renderer)).not.toContain(WAITS);
    // The change itself still waits (the status says so), so only the bar's own words go.
    expect(json(renderer)).toContain(LINE);
    run(() => renderer.unmount());
  });

  const open = async (
    deps: WardenConfigDeps,
    harnessOf?: ReturnType<typeof configChangeHarness>,
  ): Promise<ReactTestRenderer> => {
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () => client()}
        deps={harnessOf === undefined ? deps : { ...deps, useConfigChange: harnessOf.useConfigChange }}
      />,
    );
    await settle();
    return renderer;
  };

  it('should show the line on top after a reload, with no save in this session', async () => {
    const renderer = await open(quiet({ pending: async () => true }));
    expect(json(renderer)).toContain(LINE);
    expect(json(renderer)).not.toContain('/d/a/settings/kernel/files');
    expect(json(renderer)).not.toContain(WAITS);
    run(() => renderer.unmount());
  });

  it('should draw the one Decide line while the machine holds warden.yaml, and Decide opens that Request', async () => {
    const renderer = await open(quiet({ pending: async () => true }));
    expect(json(renderer)).not.toContain('Decide');
    run(() => publishHeldFiles('a', new Map([['warden.yaml', 'A3']])));
    expect(json(renderer)).toContain('Waiting for your OK');
    expect(json(renderer)).not.toContain('/d/a/settings/kernel/files');
    run(() => renderer.root.findByProps({ 'data-held-decide-button': '' }).props.onClick());
    expect(requestOpens.take('a')).toBe('A3');
    run(() => publishHeldFiles('a', undefined));
    run(() => renderer.unmount());
  });

  it('should show no line when nothing waits', async () => {
    const renderer = await open(quiet({ pending: async () => false }));
    expect(json(renderer)).not.toContain(LINE);
    run(() => renderer.unmount());
  });

  it('should show no line, and say nothing false, when the status cannot be read', async () => {
    const failing = await open(quiet({ pending: async () => Promise.reject(new Error('no answer')) }));
    const unknown = await open(quiet({ pending: async () => null }));
    for (const renderer of [failing, unknown]) {
      expect(json(renderer)).not.toContain(LINE);
      expect(json(renderer)).not.toContain('A change to these settings waits');
      run(() => renderer.unmount());
    }
  });

  for (const how of ['allowed', 'discarded']) {
    it(`should drop the line once the change is ${how}`, async () => {
      const harness = configChangeHarness(connection('a').daemonId);
      let waiting = true;
      const renderer = await open(quiet({ pending: async () => waiting }), harness);
      expect(json(renderer)).toContain(LINE);
      waiting = false;
      await harness.move(['warden']);
      await settle();
      expect(json(renderer)).not.toContain(LINE);
      run(() => renderer.unmount());
    });
  }

  /** Saves a held change on daemon `a` with the status `read` says, and returns the renderer once the save answered. */
  const heldSaveOn = async (
    read: () => Promise<boolean | null>,
    harness: ReturnType<typeof configChangeHarness>,
    daemon = 'a',
  ): Promise<ReactTestRenderer> => {
    const renderer = render(
      <Surface
        connection={connection(daemon)}
        createClient={async () => client({ updateConfig: async () => ({ ...view(), held: [LOOSEN] }) })}
        deps={quiet({ pending: read, useConfigChange: harness.useConfigChange })}
      />,
    );
    await settle();
    turnOff(renderer);
    await runAsync(async () => {
      button(renderer, 'Save Warden settings').props.onClick();
      await Promise.resolve();
    });
    await settle();
    return renderer;
  };

  for (const how of ['allowed', 'discarded']) {
    it(`should end the line, the not-applied words and the Review link once the saved change is ${how} elsewhere`, async () => {
      // Arrange — the held save is on screen, and the status says it waits
      const harness = configChangeHarness('a');
      let waiting: boolean | null = true;
      const renderer = await heldSaveOn(async () => waiting, harness);
      expect(json(renderer)).toContain(LINE);
      expect(json(renderer)).toContain(WAITS);
      expect(json(renderer)).not.toContain('Changes apply when you press Save.');

      // Act — the kernel announces warden.yaml moved, and the status no longer lists it
      waiting = false;
      await harness.move(['warden']);
      await settle();

      // Assert
      expect(json(renderer)).not.toContain(LINE);
      // A clear no from the newest read: the bar no longer says "not applied", the reasons stay, Review goes.
      expect(json(renderer)).not.toContain(WAITS);
      expect(json(renderer)).toContain('Saved for your approval.');
      expect(json(renderer)).toContain('Held for your approval: ');
      expect(json(renderer)).not.toContain('Review');
      expect(json(renderer)).toContain('Changes apply when you press Save.');
      run(() => renderer.unmount());
    });
  }

  it('should claim nothing once a change event leaves the status unreadable', async () => {
    // Arrange
    const harness = configChangeHarness('a');
    let waiting: boolean | null = true;
    const renderer = await heldSaveOn(async () => waiting, harness);

    // Act
    waiting = null;
    await harness.move(['warden']);
    await settle();

    // Assert
    expect(json(renderer)).not.toContain(LINE);
    expect(json(renderer)).toContain(WAITS);
    run(() => renderer.unmount());
  });

  it('should not let a late status of the daemon just left reach the one on screen', async () => {
    // Arrange — daemon a saves a held change; its post-save read is slow
    const harness = configChangeHarness('a');
    let release: ((value: boolean | null) => void) | undefined;
    let first = true;
    const read = (): Promise<boolean | null> => {
      if (first) {
        first = false;
        return Promise.resolve(true);
      }
      return new Promise(resolve => {
        release = resolve;
      });
    };
    const createClient: WardenClientFactory = async active =>
      active.daemonId === 'a' ? client({ updateConfig: async () => ({ ...view(), held: [LOOSEN] }) }) : client();
    const deps = quiet({ pending: read, useConfigChange: harness.useConfigChange });
    const renderer = render(<Surface connection={connection('a')} createClient={createClient} deps={deps} />);
    await settle();
    turnOff(renderer);
    await runAsync(async () => {
      button(renderer, 'Save Warden settings').props.onClick();
      await Promise.resolve();
    });
    await settle();

    // Act — switch to daemon b, whose own status says nothing waits; then a's late answer says it does
    run(() =>
      renderer.update(
        <Surface
          connection={connection('b')}
          createClient={createClient}
          deps={quiet({ pending: async () => false, useConfigChange: harness.useConfigChange })}
        />,
      ),
    );
    await settle();
    await runAsync(async () => {
      release?.(true);
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(json(renderer)).not.toContain(LINE);
    run(() => renderer.unmount());
  });

  it('should not let a late change-event read of the daemon just left reach the one on screen', async () => {
    // Arrange — daemon a is open with a waiting change; a change event starts a slow read
    const harness = configChangeHarness('a');
    let release: ((value: boolean | null) => void) | undefined;
    let reads = 0;
    const read = (): Promise<boolean | null> => {
      reads += 1;
      if (reads === 1) return Promise.resolve(true);
      return new Promise(resolve => {
        release = resolve;
      });
    };
    const createClient: WardenClientFactory = async () => client();
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={createClient}
        deps={quiet({ pending: read, useConfigChange: harness.useConfigChange })}
      />,
    );
    await settle();
    expect(json(renderer)).toContain(LINE);
    await harness.move(['warden']);

    // Act — switch to b (nothing waits there), then a's late read answers that something waits
    run(() =>
      renderer.update(
        <Surface
          connection={connection('b')}
          createClient={createClient}
          deps={quiet({ pending: async () => false, useConfigChange: harness.useConfigChange })}
        />,
      ),
    );
    await settle();
    await runAsync(async () => {
      release?.(true);
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(json(renderer)).not.toContain(LINE);
    run(() => renderer.unmount());
  });

  const capInput = (renderer: ReactTestRenderer, label: string) =>
    renderer.root.find(node => node.type === 'label' && node.children[0] === label).find(node => node.type === 'input');

  const save = async (renderer: ReactTestRenderer): Promise<void> => {
    await runAsync(async () => {
      button(renderer, 'Save Warden settings').props.onClick();
      await Promise.resolve();
    });
  };

  it('should drop the refusal of a save together with the draft it was about (Discard changes)', async () => {
    // Arrange — the daemon refuses the save
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            config: async () => view(wardenConfig({ layers: { jev: false, llm: true } })),
            updateConfig: () => Promise.reject(new Error('save refused by the daemon')),
          })
        }
        deps={quiet()}
      />,
    );
    await settle();
    turnOff(renderer);
    await save(renderer);
    await settle();
    expect(json(renderer)).toContain('save refused by the daemon');

    // Act
    run(() => button(renderer, 'Discard changes').props.onClick());

    // Assert
    expect(json(renderer)).not.toContain('save refused by the daemon');
    run(() => renderer.unmount());
  });

  it('should apply only the newest started status read: a slow post-save "waits" never beats a newer "no"', async () => {
    // Arrange — mount read true; the post-save read (2nd) is slow; the event read (3rd) answers false at once
    const harness = configChangeHarness('a');
    const slow: ((value: boolean | null) => void)[] = [];
    let reads = 0;
    const read = (): Promise<boolean | null> => {
      reads += 1;
      if (reads === 1) return Promise.resolve(true);
      if (reads === 2) return new Promise(resolve => slow.push(resolve));
      return Promise.resolve(false);
    };
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () => client({ updateConfig: async () => ({ ...view(), held: [LOOSEN] }) })}
        deps={quiet({ pending: read, useConfigChange: harness.useConfigChange })}
      />,
    );
    await settle();
    turnOff(renderer);
    await save(renderer);
    await settle();

    // Act — an allow arrives and is read; then the older read answers "waits"
    await harness.move(['warden']);
    await settle();
    await runAsync(async () => {
      slow[0]?.(true);
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(json(renderer)).not.toContain(LINE);
    run(() => renderer.unmount());
  });

  it('should reread after the save answered when a change arrived during the save, and claim nothing from an unreadable status', async () => {
    // Arrange — the PATCH answer carries the OLD values; the event arrives before it; the post-save status is unreadable
    const harness = configChangeHarness('a');
    let answer: ((value: WardenConfigView) => void) | undefined;
    let current = view(wardenConfig({ layers: { jev: false, llm: true } }));
    let reads = 0;
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            config: async () => current,
            updateConfig: () =>
              new Promise<WardenConfigView>(resolve => {
                answer = resolve;
              }),
          })
        }
        deps={quiet({
          pending: async () => (++reads === 1 ? true : null),
          useConfigChange: harness.useConfigChange,
        })}
      />,
    );
    await settle();
    turnOff(renderer);
    await save(renderer);

    // Act — the owner allows elsewhere (the file now has Warden off), then the older PATCH answer arrives
    const old = current;
    current = view(wardenConfig({ enabled: false, layers: { jev: false, llm: true } }));
    await harness.move(['warden']);
    await settle();
    await runAsync(async () => {
      answer?.({ ...old, warnings: ['Waiting for your approval: an old sentence'], held: ['an old sentence'] });
      await Promise.resolve();
    });
    await settle();

    // Assert — the page follows the newer file, and the unreadable status draws no line
    expect(renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.checked).toBe(false);
    expect(json(renderer)).not.toContain(LINE);
    run(() => renderer.unmount());
  });

  it('should not take the answers of an earlier visit to the same machine (A, then B, then A)', async () => {
    // Arrange — the first visit to a saves slowly
    let answer: ((value: WardenConfigView) => void) | undefined;
    let visits = 0;
    const createClient: WardenClientFactory = async () => {
      visits += 1;
      return visits === 1
        ? client({
            updateConfig: () =>
              new Promise<WardenConfigView>(resolve => {
                answer = resolve;
              }),
          })
        : client();
    };
    const renderer = render(<Surface connection={connection('a')} createClient={createClient} />);
    await settle();
    turnOff(renderer);
    await save(renderer);

    // Act — to b, back to a, then the first visit's answer arrives
    run(() => renderer.update(<Surface connection={connection('b')} createClient={createClient} />));
    await settle();
    run(() => renderer.update(<Surface connection={connection('a')} createClient={createClient} />));
    await settle();
    await runAsync(async () => {
      answer?.({ ...view(), held: [LOOSEN] });
      await Promise.resolve();
    });
    await settle();

    // Assert — nothing of the old visit lands, and the form is not left saving
    expect(json(renderer)).not.toContain(WAITS);
    expect(json(renderer)).not.toContain(LOOSEN);
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(true);
    run(() => renderer.unmount());
  });

  it('should drop the line when the change is allowed while a draft is being typed, and keep the draft', async () => {
    // Arrange — the page shows the line, and the owner has started another edit
    const harness = configChangeHarness('a');
    let waiting = true;
    const renderer = await open(quiet({ pending: async () => waiting }), harness);
    expect(json(renderer)).toContain(LINE);
    turnOff(renderer);

    // Act
    waiting = false;
    await harness.move(['warden']);
    await settle();

    // Assert
    expect(json(renderer)).not.toContain(LINE);
    expect(renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.checked).toBe(false);
    run(() => renderer.unmount());
  });

  it('should not let a settings read started before a Save land over the Save’s answer', async () => {
    // Arrange — an event starts a slow read that will answer with the OLD values
    const harness = configChangeHarness('a');
    const oldView = view(wardenConfig({ layers: { jev: false, llm: true } }));
    let release: ((value: WardenConfigView) => void) | undefined;
    let reads = 0;
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            config: () => {
              reads += 1;
              if (reads === 1) return Promise.resolve(oldView);
              return new Promise<WardenConfigView>(resolve => {
                release = resolve;
              });
            },
            updateConfig: async () => view(wardenConfig({ enabled: false, layers: { jev: false, llm: true } })),
          })
        }
        deps={quiet({ useConfigChange: harness.useConfigChange })}
      />,
    );
    await settle();
    await harness.move(['warden']);
    turnOff(renderer);

    // Act — the owner saves; then the older read answers
    await save(renderer);
    await settle();
    await runAsync(async () => {
      release?.(oldView);
      await Promise.resolve();
    });
    await settle();

    // Assert — the Save's answer stands
    expect(renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.checked).toBe(false);
    run(() => renderer.unmount());
  });

  it('should read again after a Save that FAILED when a change arrived during it', async () => {
    // Arrange
    const harness = configChangeHarness('a');
    let refuse: ((reason: Error) => void) | undefined;
    let reads = 0;
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            config: async () => {
              reads += 1;
              return view(wardenConfig({ layers: { jev: false, llm: true } }));
            },
            updateConfig: () =>
              new Promise<WardenConfigView>((_, reject) => {
                refuse = reject;
              }),
          })
        }
        deps={quiet({ useConfigChange: harness.useConfigChange })}
      />,
    );
    await settle();
    turnOff(renderer);
    await save(renderer);
    await harness.move(['warden']);
    await settle();
    expect(reads).toBe(1);

    // Act
    await runAsync(async () => {
      refuse?.(new Error('save refused'));
      await Promise.resolve();
    });
    await settle();

    // Assert — the reread ran after the Save ended
    expect(reads).toBe(2);
    run(() => renderer.unmount());
  });

  it('should not lose a change that arrived while the first read was under way', async () => {
    // Arrange
    const harness = configChangeHarness('a');
    let release: ((value: WardenConfigView) => void) | undefined;
    let reads = 0;
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            config: () => {
              reads += 1;
              if (reads > 1) return Promise.resolve(view(wardenConfig({ layers: { jev: false, llm: true } })));
              return new Promise<WardenConfigView>(resolve => {
                release = resolve;
              });
            },
          })
        }
        deps={quiet({ useConfigChange: harness.useConfigChange })}
      />,
    );
    await settle();

    // Act — an event while the first read is open, then the first read answers
    await harness.move(['warden']);
    await runAsync(async () => {
      release?.(view(wardenConfig({ layers: { jev: false, llm: true } })));
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(reads).toBe(2);
    run(() => renderer.unmount());
  });

  it('should not carry an old value back: an approved cap is shown and is not in the next PATCH', async () => {
    // Arrange — the owner is typing; meanwhile the held change (a cap 2 -> 3) is allowed
    const harness = configChangeHarness('a');
    const base = wardenConfig({ layers: { jev: true, llm: true } });
    let fresh = base;
    const patches: WardenConfigPatch[] = [];
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            config: async () => view(fresh),
            updateConfig: async patch => {
              patches.push(patch);
              return view(fresh);
            },
          })
        }
        deps={quiet({ useConfigChange: harness.useConfigChange })}
      />,
    );
    await settle();
    // The draft changes a SIBLING cap of the same section
    run(() => capInput(renderer, 'Jev cap ($/day)').props.onChange({ target: { value: '0.75' } }));
    fresh = { ...base, caps: { ...base.caps, investigationUsdPerDay: 3 } };

    // Act
    await harness.move(['warden']);
    await settle();
    // The approved cap is in its INPUT before the next save, and the typed sibling is kept
    expect(capInput(renderer, 'LLM cap ($/day)').props.value).toBe(3);
    expect(capInput(renderer, 'Jev cap ($/day)').props.value).toBe(0.75);
    await save(renderer);
    await settle();

    // Assert — only what the person touched travels, and the approved cap is on screen
    expect(patches).toEqual([{ caps: { jevUsdPerDay: 0.75 } }]);
    run(() => renderer.unmount());
  });

  it('should show the held sentences as a receipt that goes with the next edit', async () => {
    // Arrange
    const renderer = await saveWith({ ...view(), held: [LOOSEN] }, quiet({ pending: async () => true }));
    expect(json(renderer)).toContain(`Held for your approval: ${LOOSEN}`);
    expect(json(renderer)).not.toContain('Waiting for your approval');

    // Act
    run(() => renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.onChange({ target: { checked: false } }));

    // Assert
    expect(json(renderer)).not.toContain(`Held for your approval: ${LOOSEN}`);
    run(() => renderer.unmount());
  });

  it('should read again after a FAILED Save even when no event came after the read it dropped', async () => {
    // Arrange — an event starts a read (it will never answer: the Save drops it); then the Save fails
    const harness = configChangeHarness('a');
    let refuse: ((reason: Error) => void) | undefined;
    let reads = 0;
    const fresh = view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-newer' }] }));
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            config: () => {
              reads += 1;
              if (reads === 1) return Promise.resolve(view(wardenConfig({ layers: { jev: false, llm: true } })));
              if (reads === 2) return new Promise<WardenConfigView>(() => undefined);
              return Promise.resolve(fresh);
            },
            updateConfig: () =>
              new Promise<WardenConfigView>((_, reject) => {
                refuse = reject;
              }),
          })
        }
        deps={quiet({ useConfigChange: harness.useConfigChange })}
      />,
    );
    await settle();
    await harness.move(['warden']);
    turnOff(renderer);
    await save(renderer);

    // Act
    await runAsync(async () => {
      refuse?.(new Error('save refused'));
      await Promise.resolve();
    });
    await settle();

    // Assert — the event's newer values are on the page
    expect(json(renderer)).toContain('save refused');
    expect(json(renderer)).toContain('claude-auto-newer');
    run(() => renderer.unmount());
  });

  it('should keep the held reasons through the save’s own config event, and drop them with the next edit', async () => {
    // Arrange — a held save, whose own write makes the kernel announce a change
    const harness = configChangeHarness('a');
    const renderer = await heldSaveOn(async () => true, harness);
    expect(json(renderer)).toContain(`Held for your approval: ${LOOSEN}`);

    // Act
    await harness.move(['warden']);
    await settle();

    // Assert
    expect(json(renderer)).toContain(`Held for your approval: ${LOOSEN}`);
    run(() => renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.onChange({ target: { checked: false } }));
    expect(json(renderer)).not.toContain(`Held for your approval: ${LOOSEN}`);
    run(() => renderer.unmount());
  });

  it('should keep a refresh that was queued while the person types (a typed change over fresh values)', async () => {
    // Arrange — an event starts a read that will bring a newer login list
    const harness = configChangeHarness('a');
    let release: ((value: WardenConfigView) => void) | undefined;
    let reads = 0;
    const fresh = view(wardenConfig({ layers: { jev: false, llm: true }, accounts: [{ agent: 'claude-auto-newer' }] }));
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            config: () => {
              reads += 1;
              if (reads === 1) return Promise.resolve(view(wardenConfig({ layers: { jev: false, llm: true } })));
              return new Promise<WardenConfigView>(resolve => {
                release = resolve;
              });
            },
          })
        }
        deps={quiet({ useConfigChange: harness.useConfigChange })}
      />,
    );
    await settle();
    await harness.move(['warden']);

    // Act — the refresh answer and the typed change land in the same batch
    await runAsync(async () => {
      release?.(fresh);
      renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.onChange({ target: { checked: false } });
      await Promise.resolve();
    });
    await settle();

    // Assert — the typed change AND the fresh values
    expect(renderer.root.findByProps({ 'aria-label': 'Warden on' }).props.checked).toBe(false);
    expect(json(renderer)).toContain('claude-auto-newer');
    run(() => renderer.unmount());
  });

  it('should start no more reads once the page is gone and a Save settles', async () => {
    // Arrange
    let answer: ((value: WardenConfigView) => void) | undefined;
    let reads = 0;
    const renderer = render(
      <Surface
        connection={connection('a')}
        createClient={async () =>
          client({
            config: async () => {
              reads += 1;
              return view(wardenConfig({ layers: { jev: false, llm: true } }));
            },
            updateConfig: () =>
              new Promise<WardenConfigView>(resolve => {
                answer = resolve;
              }),
          })
        }
      />,
    );
    await settle();
    turnOff(renderer);
    await save(renderer);
    const before = reads;

    // Act — the page goes, then the Save answers
    run(() => renderer.unmount());
    await runAsync(async () => {
      answer?.(view());
      await Promise.resolve();
    });
    await settle();

    // Assert
    expect(reads).toBe(before);
  });

  it('should not run naming the stored key and a Save at the same time', async () => {
    // Arrange — the key is being named (the answer is pending)
    const renderer = render(
      <Surface
        connection={connection('a')}
        deps={quiet({ speedups: async () => speedups(true) })}
        createClient={async () =>
          client({
            config: async () => ({ ...view(wardenConfig({ layers: { jev: true, llm: false } })), jevKey: 'not_named' }),
            nameJevKey: () => new Promise(() => undefined),
          })
        }
      />,
    );
    await settle();
    await runAsync(async () => {
      button(renderer, 'Use stored key').props.onClick();
      await Promise.resolve();
    });
    turnOff(renderer);

    // Assert — Save is off while the naming runs
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(true);
    run(() => renderer.unmount());
  });

  it('should end the held reasons with no link: the one Decide line and the Requests window are the way to the yes', async () => {
    // Arrange + Act
    const renderer = await saveWith({ ...view(), held: [LOOSEN] }, quiet({ pending: async () => true }));

    // Assert
    expect(json(renderer)).toMatch(/Held for your approval: /);
    expect(json(renderer)).not.toContain('Review');
    expect(json(renderer)).not.toContain('/d/a/settings/kernel/files');
    run(() => renderer.unmount());
  });
});
