import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { LayeredProfileCatalogSchema, type MachineView } from '../../../../../../contract/index.ts';
import { AddRuntime } from '../../../../../../app/features/fleet/runtimes/add-runtime.tsx';
import type { MachineData } from '../../../../../../app/features/fleet/runtimes/machine-data.ts';
import { useAccountChanges } from '../../../../../../app/features/fleet/shell/apply-change-panel.tsx';
import { type PlacedPanel, WithSlotPanels } from '@ferretry/app/testing';
import { type ReactNode, useState } from 'react';
import {
  choose as chooseBox,
  closeBox,
  labelOf,
  openBox,
  optionsOpen,
  shownBy,
} from '../../../../support/select-box.ts';
import { HARNESSES } from '../../../../../../app/lib/logins-view.ts';
import { interact, type Mounted, mount as mountView, must } from '../../../../support/dom.ts';
import {
  APPLIED,
  BACKUP_PATH,
  type Call,
  CHANGE_ID,
  CREDENTIALS,
  credential,
  DATA,
  LANDED_FILE,
  machine,
  PROFILES,
  profile,
  READS,
  ROLLBACK_INCOMPLETE,
  ROLLED_BACK,
  runtime,
  scripted,
  stagedFrom,
  UNRESTORED_PATH,
  withStatus,
} from '../account-support.ts';
import { credentialsOf, NOT_INSTALLED_CODEX, refusal, withRuntime } from './support-b.ts';
import {
  ADD_RUNTIME_LOGIN_SLOT,
  ADD_RUNTIME_SIGN_IN_SLOT,
  isAddRuntimeLoginSlotProps,
  isAddRuntimeSignInSlotProps,
} from '../../../../../../contract/index.ts';

const APPLY = `POST /v1/runtimes/proposals/${CHANGE_ID}/apply`;
const PROPOSE = 'POST /v1/runtimes/proposals';
const SETTINGS = '/d/d1/settings/runtimes/runtimes';
/** Where another tab is: its Settings path on this daemon, with the page in the hash. */
const SIGN_INS = '/d/d1/settings/logins/logins#machines/studio-mac/sign-ins';

const NO_LOGINS: MachineData = { ...DATA, credentials: credentialsOf() };
const NO_PROFILES: MachineData = {
  ...DATA,
  profiles: LayeredProfileCatalogSchema.parse({ ...PROFILES, profiles: [] }),
};
const SIGN_IN_NEEDED: MachineData = {
  ...DATA,
  credentials: credentialsOf(
    credential({ id: 'claude-work', label: 'work', ...withStatus('needs_sign_in'), usedBy: ['claude-work'] }),
    CREDENTIALS.logins[0] as unknown as Record<string, unknown>,
  ),
};

const mounted: Mounted[] = [];

beforeEach(() => window.history.pushState({}, '', SETTINGS));

afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
  window.location.hash = '';
  window.history.pushState({}, '', '/');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

const waitFor = async (container: ParentNode, selector: string): Promise<Element> => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const found = container.querySelector(selector);
    if (found !== null) return found;
    await interact(() => new Promise(resolve => setTimeout(resolve, 5)));
  }
  throw new Error(`expected ${selector} to appear`);
};

const click = async (container: ParentNode, selector: string): Promise<void> => {
  const element = must(container.querySelector<HTMLElement>(selector), selector);
  await interact(() => element.click());
};

const loginBox = (container: ParentNode): HTMLElement =>
  must(container.querySelector<HTMLElement>('[data-add-runtime-credential-select]'), 'login select');

const profileBox = (container: ParentNode): HTMLElement =>
  must(container.querySelector<HTMLElement>('[data-add-runtime-profile-select]'), 'profile select');

/** Picks a login by its stored id: the list names logins in plain words and shows no id, so the id is found in the list's own order (Claude's logins, then Codex's). */
const pickLogin = async (container: ParentNode, id: string, data: MachineData = DATA): Promise<void> => {
  const host = loginBox(container);
  await openBox(host);
  const ordered = HARNESSES.flatMap(harness => data.credentials.logins.filter(login => login.harness === harness));
  const option = must(optionsOpen()[ordered.findIndex(login => login.id === id)], `the login ${id}`);
  await interact(() => option.click());
};

const pickProfile = (container: ParentNode, name: string): Promise<void> => chooseBox(profileBox(container), name);

/** The labels of a select box's options, read from its open list. */
const labelsOf = async (host: HTMLElement): Promise<string[]> => {
  await openBox(host);
  const labels = optionsOpen().map(labelOf);
  await closeBox(host);
  return labels;
};

const loginsOf = (container: ParentNode): Promise<string[]> => labelsOf(loginBox(container));
const profilesOf = (container: ParentNode): Promise<string[]> => labelsOf(profileBox(container));
const loginShown = (container: ParentNode): string => shownBy(loginBox(container));
const profileShown = (container: ParentNode): string => shownBy(profileBox(container));

const text = (container: ParentNode, selector: string): string =>
  must(container.querySelector(selector), selector).textContent ?? '';

interface HostOptions {
  readonly data?: MachineData;
  /** What every re-read answers. */
  readonly after?: MachineData;
  readonly routes?: Record<string, unknown>;
  readonly calls?: Call[];
  readonly machine?: MachineView | null;
  readonly online?: boolean;
  readonly finishes?: string[];
  readonly made?: string[];
  readonly reloads?: string[];
  /** The panels the layout places in the slots the page offers; none: the page as drawn outside a shell. */
  readonly slots?: Readonly<Record<string, readonly PlacedPanel[]>>;
}

const mountHost = async (options: HostOptions = {}) => {
  const client = scripted(options.routes ?? READS(), options.calls);
  const initial = options.data ?? DATA;
  const Shell = ({ children }: { readonly children: ReactNode }) =>
    options.slots === undefined ? <>{children}</> : <WithSlotPanels slots={options.slots}>{children}</WithSlotPanels>;

  function Host() {
    const [data, setData] = useState<MachineData>(initial);
    const changes = useAccountChanges({ client });
    return (
      <Shell>
        <AddRuntime
          data={data}
          reload={async () => {
            options.reloads?.push('reload');
            const next = options.after ?? data;
            setData(next);
            return next;
          }}
          changes={changes}
          machine={options.machine === undefined ? machine() : options.machine}
          machineName="studio-mac"
          online={options.online ?? true}
          onFinish={() => options.finishes?.push('finish')}
        />
      </Shell>
    );
  }

  const view = await mountView(<Host />);
  mounted.push(view);
  await settle();
  return view;
};

const STAGED_ROUTES = (data: MachineData = DATA) => ({
  ...READS(data),
  [PROPOSE]: (call: Call) => stagedFrom(call),
  [APPLY]: APPLIED,
});

const proposed = (calls: readonly Call[]): unknown[] =>
  calls.filter(call => call.route === PROPOSE).map(call => call.body);

const submit = (container: ParentNode): HTMLButtonElement =>
  must([...container.querySelectorAll<HTMLButtonElement>('[data-change-submit]')].at(-1), 'submit');

const DUAL = credential({
  id: 'deepseek',
  store: 'environment',
  email: undefined,
  harnesses: ['claude-code', 'codex'],
  usedBy: [],
});
const DUAL_DATA: MachineData = {
  ...DATA,
  credentials: credentialsOf(CREDENTIALS.logins[0] as unknown as Record<string, unknown>, DUAL),
  profiles: LayeredProfileCatalogSchema.parse({
    ...PROFILES,
    profiles: [
      profile({ name: 'Default' }),
      profile({ name: 'Codex work', scope: { kind: 'scoped', scope: 'codex' } }),
    ],
  }),
};

const nameInput = (container: ParentNode): HTMLInputElement =>
  must(container.querySelector<HTMLInputElement>('[data-add-runtime-name]'), 'name field');

const typeName = async (container: ParentNode, value: string): Promise<void> => {
  const input = nameInput(container);
  await interact(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const harnessRadio = (container: ParentNode, key: string): HTMLInputElement =>
  must(container.querySelector<HTMLInputElement>(`[data-add-runtime-harness="${key}"] input`), `the ${key} radio`);

const harnessesOf = (container: ParentNode): string[] =>
  [...container.querySelectorAll('[data-add-runtime-harness]')].map(
    label => label.getAttribute('data-add-runtime-harness') ?? '',
  );

const modelBox = (container: ParentNode): HTMLElement =>
  must(container.querySelector<HTMLElement>('[data-add-runtime-model-select]'), 'model select');

describe('Add runtime: the page', () => {
  it('is one short form: a way back, Login, Harness and Name already filled in, and Add runtime', async () => {
    const finishes: string[] = [];
    const view = await mountHost({ finishes });
    expect(text(view.container, 'h3')).toBe('Add runtime');
    expect(text(view.container, '[data-page-back]')).toBe('Runtimes');
    expect(
      [...view.container.querySelectorAll('[data-add-runtime-part]')].map(part =>
        part.getAttribute('data-add-runtime-part'),
      ),
    ).toEqual(['login', 'harness', 'name', 'profile']);
    expect(loginShown(view.container)).toBe('Claude · personal');
    expect(harnessesOf(view.container)).toEqual(['claude-code']);
    expect(harnessRadio(view.container, 'claude-code').checked).toBe(true);
    expect(nameInput(view.container).value).not.toBe('');
    expect(submit(view.container).textContent).toBe('Add runtime');
    expect(submit(view.container).disabled).toBe(false);
    await click(view.container, '[data-page-back]');
    expect(finishes).toEqual(['finish']);
  });

  it('waits while the machine is offline, even with everything chosen', async () => {
    const view = await mountHost({ online: false });
    expect(submit(view.container).disabled).toBe(true);
  });
});

describe('Add runtime: plain names (Q8a)', () => {
  it('no stored login or runtime id reads as a name, and no id is drawn at all', async () => {
    const view = await mountHost();
    const words = view.container.textContent ?? '';
    for (const id of ['claude-personal', 'claude-default', 'claude-work', 'rt-claude-default'])
      expect(words, id).not.toContain(id);
    expect(view.container.querySelector('[data-add-runtime-id]')).toBeNull();
  });
});

describe('Add runtime: Login', () => {
  it('lists the logins, claude first, in plain words', async () => {
    const view = await mountHost();
    expect(await loginsOf(view.container)).toEqual(['Claude · personal', 'Claude · work', 'ChatGPT']);
    expect(view.container.querySelector('[data-add-runtime-login-sub]')).toBeNull();
  });

  it('says what state a login that is not ready is in, under the login', async () => {
    const view = await mountHost({ data: SIGN_IN_NEEDED });
    await pickLogin(view.container, 'claude-work', SIGN_IN_NEEDED);
    expect(text(view.container, '[data-add-runtime-login-sub]')).toContain('Needs sign-in');
  });

  it('says in the words of the terminal when the login is the one signed in on this machine and is not ready', async () => {
    const host: MachineData = {
      ...DATA,
      credentials: credentialsOf(
        credential({ id: 'claude-personal', store: 'host', label: 'personal', ...withStatus('checking') }),
      ),
    };
    const view = await mountHost({ data: host });
    expect(text(view.container, '[data-add-runtime-login-sub]')).toMatch(/\S/u);
    expect(text(view.container, '[data-add-runtime-login-sub]')).not.toContain('claude-personal');
  });

  it('names no tool that is not on this machine, and still says which one runs', async () => {
    const calls: Call[] = [];
    const view = await mountHost({
      data: DUAL_DATA,
      machine: NOT_INSTALLED_CODEX,
      calls,
      routes: STAGED_ROUTES(DUAL_DATA),
    });
    await pickLogin(view.container, 'deepseek', DUAL_DATA);
    expect(harnessesOf(view.container)).toEqual(['claude-code']);
    expect(view.container.textContent).not.toContain('Codex');
    await click(view.container, '[data-change-submit]');
    await settle();
    expect(proposed(calls)).toMatchObject([{ change: { credential: 'deepseek', harness: 'claude-code' } }]);
  });

  it('with none of a login’s tools here, says which it needs and that they are not installed', async () => {
    const none = {
      ...NOT_INSTALLED_CODEX,
      tools: NOT_INSTALLED_CODEX.tools.map(tool => ({ ...tool, installed: false })),
    };
    const view = await mountHost({ data: DUAL_DATA, machine: none });
    await pickLogin(view.container, 'deepseek', DUAL_DATA);
    expect(harnessesOf(view.container)).toEqual(['claude-code', 'codex']);
    expect(text(view.container, '[data-add-runtime-harness="codex"]')).toContain('not installed');
  });

  it('E12: with no logins it says so, offers to add one, and cannot be sent', async () => {
    const view = await mountHost({ data: NO_LOGINS });
    expect(text(view.container, '[data-add-runtime-no-logins]')).toBe('There is no login on studio-mac yet.');
    expect(view.container.querySelector('[data-add-row="login"]')).not.toBeNull();
    expect(view.container.querySelector('[data-add-runtime-name]')).toBeNull();
    expect(submit(view.container).disabled).toBe(true);
  });

  it('picking another login starts the harness and the name over, unless the name was typed', async () => {
    const view = await mountHost();
    await pickLogin(view.container, 'codex');
    expect(harnessesOf(view.container)).toEqual(['codex']);
    expect(nameInput(view.container).value).toBe('ChatGPT 2');
    await typeName(view.container, 'Mine');
    await pickLogin(view.container, 'claude-work');
    expect(harnessesOf(view.container)).toEqual(['claude-code']);
    expect(nameInput(view.container).value, 'a name somebody typed is theirs').toBe('Mine');
  });

  it('E13: a login that needs sign-in links to its sign-in under the login', async () => {
    const view = await mountHost({ data: SIGN_IN_NEEDED });
    await pickLogin(view.container, 'claude-work', SIGN_IN_NEEDED);
    const link = must(view.container.querySelector('[data-add-runtime-needs-sign-in] a'), 'sign-in link');
    expect(link.textContent).toBe('Sign in');
  });
});

describe('Add runtime: Add a new login', () => {
  it('without Logins’ panel placed, links to its Sign-ins tab', async () => {
    const view = await mountHost({ machine: NOT_INSTALLED_CODEX });
    expect(view.container.querySelector('[data-add-runtime-new-login]')).toBeNull();
    const row = must(view.container.querySelector<HTMLAnchorElement>('[data-add-row="login"]'), 'login row');
    expect(row.getAttribute('href')).toBe(SIGN_INS);
    expect(row.textContent).toBe('Add a login on the Logins page');
  });

  it('follows the link inside the app: the path moves to Logins’ tab without a reload', async () => {
    const view = await mountHost();
    await click(view.container, '[data-add-row="login"]');
    expect(window.location.pathname).toBe('/d/d1/settings/logins/logins');
    expect(window.location.hash).toBe('#machines/studio-mac/sign-ins');
  });
});

/**
 * The two slots the page offers, filled by stand-in panels: they draw what the page handed them (the props the contract
 * names, and the subject) and answer through the callbacks only, as Logins' real panels do (its own suite draws those).
 */
const PLACED: Record<string, readonly PlacedPanel[]> = {
  [ADD_RUNTIME_LOGIN_SLOT]: [
    {
      plugin: 'logins',
      id: 'add-runtime-login',
      view: props => (
        <div data-fake-add-login={String(isAddRuntimeLoginSlotProps(props))}>
          <button
            type="button"
            data-fake-add=""
            onClick={() => (props['onAdded'] as (id: string) => void)('claude-new')}
          >
            Add
          </button>
        </div>
      ),
    },
  ],
  [ADD_RUNTIME_SIGN_IN_SLOT]: [
    {
      plugin: 'logins',
      id: 'add-runtime-sign-in',
      view: props => (
        <div
          data-fake-sign-in={`${String(props['subject'])}:${String(props['harness'])}:${String(isAddRuntimeSignInSlotProps(props))}`}
        >
          <button type="button" data-fake-signed-in="" onClick={() => (props['onSignedIn'] as () => void)()}>
            Done
          </button>
        </div>
      ),
    },
  ],
};

const NEW_LOGIN: MachineData = {
  ...DATA,
  credentials: credentialsOf(
    credential({ id: 'claude-new', label: 'new', ...withStatus('needs_sign_in'), usedBy: [] }),
    CREDENTIALS.logins[0] as unknown as Record<string, unknown>,
  ),
};

describe('Add runtime: a login added and signed in right here', () => {
  it('opens Logins’ add-login panel under the list, and Cancel closes it', async () => {
    const view = await mountHost({ slots: PLACED });
    const row = must(view.container.querySelector<HTMLButtonElement>('[data-add-row="login"]'), 'login row');
    expect(row.tagName).toBe('BUTTON');
    expect(row.getAttribute('href')).toBeNull();
    expect(row.textContent).toBe('Add a new login');
    expect(view.container.querySelector('[data-slot]')).toBeNull();
    await click(view.container, '[data-add-row="login"]');
    expect(text(view.container, '[data-add-row="login"]')).toBe('Cancel adding a login');
    expect(
      view.container.querySelector(`[data-slot="${ADD_RUNTIME_LOGIN_SLOT}"] [data-fake-add-login="true"]`),
    ).not.toBeNull();
    expect(window.location.pathname).toBe(SETTINGS);
    await click(view.container, '[data-add-row="login"]');
    expect(view.container.querySelector('[data-slot]')).toBeNull();
  });

  it('a login added there is re-read, listed and picked, and the panel closes', async () => {
    const reloads: string[] = [];
    const view = await mountHost({ slots: PLACED, after: NEW_LOGIN, reloads });
    expect(view.container.querySelector('[data-add-runtime-credential="claude-new"]')).toBeNull();
    await click(view.container, '[data-add-row="login"]');
    await click(view.container, '[data-fake-add]');
    await settle();
    expect(reloads).toEqual(['reload']);
    expect(view.container.querySelector('[data-slot]')?.getAttribute('data-slot')).toBe(ADD_RUNTIME_SIGN_IN_SLOT);
    expect(loginShown(view.container)).toBe('Claude · new');
    expect(view.container.querySelector('[data-add-runtime-part="name"]')).not.toBeNull();
  });

  it('E13: a picked login that needs sign-in draws Logins’ sign-in panel for it, and a finished one re-reads', async () => {
    const reloads: string[] = [];
    const view = await mountHost({ data: SIGN_IN_NEEDED, slots: PLACED, reloads });
    await pickLogin(view.container, 'claude-work', SIGN_IN_NEEDED);
    expect(view.container.querySelector('a[data-add-runtime-sign-in]')).toBeNull();
    expect(
      view.container
        .querySelector(
          `[data-add-runtime-sign-in-panel="claude-work"] [data-slot="${ADD_RUNTIME_SIGN_IN_SLOT}"] [data-fake-sign-in]`,
        )
        ?.getAttribute('data-fake-sign-in'),
    ).toBe('claude-work:claude-code:true');
    await click(view.container, '[data-fake-signed-in]');
    expect(reloads).toEqual(['reload']);
  });

  it('with no panel placed in a slot each falls back to the link to Logins’ Sign-ins tab', async () => {
    const view = await mountHost({ data: SIGN_IN_NEEDED, slots: { [ADD_RUNTIME_LOGIN_SLOT]: [] } });
    expect(view.container.querySelector('[data-add-row="login"]')?.getAttribute('href')).toBe(SIGN_INS);
    await pickLogin(view.container, 'claude-work', SIGN_IN_NEEDED);
    expect(view.container.querySelector('[data-add-runtime-sign-in]')?.getAttribute('href')).toBe(
      `${SIGN_INS}/claude-work`,
    );
  });

  it('off a machine page there is no daemon to draw the slots for, so the link stays', async () => {
    window.history.pushState({}, '', '/');
    const view = await mountHost({ slots: PLACED });
    expect(view.container.querySelector('[data-add-row="login"]')?.tagName).toBe('A');
    expect(view.container.querySelector('[data-add-row="login"]')?.getAttribute('href')).toBe(
      '#machines/studio-mac/sign-ins',
    );
  });
});

describe('Add runtime: Name', () => {
  it('is filled in with the login’s name, and typing one sends it as the runtime’s label', async () => {
    const calls: Call[] = [];
    const view = await mountHost({ calls, routes: STAGED_ROUTES() });
    await typeName(view.container, '  Work Claude ');
    await click(view.container, '[data-change-submit]');
    await waitFor(view.container, '[data-change-refusal], [data-add-runtime]');
    expect(proposed(calls)).toMatchObject([{ change: { kind: 'runtime.put', label: 'Work Claude', create: true } }]);
  });

  it('is refused while it is the name of another runtime, and the sentence says which name', async () => {
    const view = await mountHost();
    await typeName(view.container, ' claude · WORK');
    expect(text(view.container, '[data-add-runtime-name-taken]')).toBe(
      'claude · WORK is already the name of another runtime.',
    );
    expect(nameInput(view.container).getAttribute('aria-invalid')).toBe('true');
    expect(submit(view.container).disabled).toBe(true);
    await typeName(view.container, 'Something new');
    expect(view.container.querySelector('[data-add-runtime-name-taken]')).toBeNull();
    expect(submit(view.container).disabled).toBe(false);
    await typeName(view.container, '   ');
    expect(submit(view.container).disabled).toBe(true);
  });

  it('is offered the login’s name, then the first number that is free, and never the harness', async () => {
    const view = await mountHost();
    await pickLogin(view.container, 'claude-work');
    expect(nameInput(view.container).value).toBe('Claude · work 2');
    // A third one on the same login and harness is numbered from 2.
    const twins = withRuntime(
      DATA,
      runtime({
        name: 'claude-work-2',
        credential: { id: 'claude-work', store: 'ferretry', label: 'work', status: 'refresh_due' },
        label: 'Claude · work 2',
      }),
    );
    const again = await mountHost({ data: twins });
    await pickLogin(again.container, 'claude-work', twins);
    expect(nameInput(again.container).value).toBe('Claude · work 3');
  });
});

describe('Add runtime: the runtime Ferretry made for this login', () => {
  const DS = credential({
    id: 'ds',
    label: 'DS',
    store: 'environment',
    email: undefined,
    harnesses: ['claude-code', 'opencode'],
    usedBy: ['claude-ds'],
    usedByDerived: ['claude-ds'],
  });
  const made = runtime({ name: 'claude-ds', credential: { id: 'ds', store: 'environment', status: 'ready' } });
  const ONLY_MADE: MachineData = withRuntime(
    { ...DATA, credentials: credentialsOf(DS), runtimes: { ...DATA.runtimes, runtimes: [] } },
    made,
  );
  const BOTH_TOOLS = machine({
    tools: [
      { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/local/bin/claude' },
      { harness: 'opencode', label: 'OpenCode', installed: true, command: '/usr/local/bin/opencode' },
    ],
  });

  it('stays beside a second runtime of its own tool family, and the name offered gets a number', async () => {
    const view = await mountHost({ data: ONLY_MADE, machine: BOTH_TOOLS });
    expect(harnessesOf(view.container)).toContain('claude-code');
    expect(harnessRadio(view.container, 'claude-code').checked, 'the tool it does not run yet is picked').toBe(false);
    await click(view.container, '[data-add-runtime-harness="claude-code"] input');
    expect(view.container.querySelector('[data-add-runtime-leaving]')).toBeNull();
    expect(nameInput(view.container).value).toBe(loginShown(view.container) + ' 2');
  });

  it('says a new one for another tool takes the place of it, and offers the login’s own name, which that frees', async () => {
    const view = await mountHost({ data: ONLY_MADE, machine: BOTH_TOOLS });
    await click(view.container, '[data-add-runtime-harness="opencode"] input');
    expect(text(view.container, '[data-add-runtime-leaving]')).toContain('This takes the place of');
    expect(text(view.container, '[data-add-runtime-leaving]')).toContain('which Ferretry made for this login');
    expect(nameInput(view.container).value).toBe(loginShown(view.container));
    expect(view.container.querySelector('[data-add-runtime-name-taken]')).toBeNull();
    expect(submit(view.container).disabled).toBe(false);
  });

  it('never takes the place of the machine’s default, and says nothing when the login has no made one', async () => {
    const keeps = await mountHost({
      data: ONLY_MADE,
      machine: machine({ defaultRuntime: 'claude-ds', tools: BOTH_TOOLS.tools }),
    });
    await click(keeps.container, '[data-add-runtime-harness="opencode"] input');
    expect(keeps.container.querySelector('[data-add-runtime-leaving]')).toBeNull();
    expect(nameInput(keeps.container).value).toBe(loginShown(keeps.container) + ' 2');
    const plain = await mountHost();
    expect(plain.container.querySelector('[data-add-runtime-leaving]')).toBeNull();
  });
});

describe('Add runtime: Model and More', () => {
  const WITH_MODELS: MachineData = (() => {
    const runtimes = DATA.runtimes.runtimes.map(item =>
      item.credential.id === 'claude-personal' && item.harness === 'claude-code'
        ? {
            ...item,
            models: {
              catalog: {
                id: 'anthropic',
                label: 'Anthropic',
                origin: 'built-in' as const,
                customIds: false,
                docs: 'https://example.test',
              },
              default: 'Sonnet 5.5',
              choices: [
                { id: 'Sonnet 5.5', label: 'Sonnet 5.5 (catalog)', efforts: [], available: true },
                { id: 'Opus 5.5', label: 'Opus 5.5 (catalog)', efforts: [], available: true },
                { id: 'Haiku 5.5', label: 'Haiku 5.5', efforts: [], available: false },
              ],
            },
          }
        : item,
    );
    return { ...DATA, runtimes: { ...DATA.runtimes, runtimes } as MachineData['runtimes'] };
  })();

  it('offers the models the daemon names for it, by their catalog labels, on the one it starts on, and never an unavailable one', async () => {
    const view = await mountHost({ data: WITH_MODELS });
    expect(shownBy(modelBox(view.container))).toBe('Sonnet 5.5 (catalog)');
    expect(await labelsOf(modelBox(view.container))).toEqual(['Sonnet 5.5 (catalog)', 'Opus 5.5 (catalog)']);
    expect(view.container.textContent).not.toContain('id claude-personal');
  });

  it('sends a model only when it is not the one the runtime starts on anyway', async () => {
    const calls: Call[] = [];
    const view = await mountHost({ data: WITH_MODELS, calls, routes: STAGED_ROUTES(WITH_MODELS) });
    await chooseBox(modelBox(view.container), 'Opus 5.5 (catalog)');
    await click(view.container, '[data-change-submit]');
    await waitFor(view.container, '[data-add-runtime]');
    expect(proposed(calls)).toMatchObject([{ change: { kind: 'runtime.put', model: 'Opus 5.5' } }]);
    const quiet: Call[] = [];
    const same = await mountHost({ data: WITH_MODELS, calls: quiet, routes: STAGED_ROUTES(WITH_MODELS) });
    await click(same.container, '[data-change-submit]');
    await waitFor(same.container, '[data-add-runtime]');
    expect(proposed(quiet)[0]).not.toHaveProperty('change.model');
  });

  it('draws no model box when the daemon names no models for it', async () => {
    const view = await mountHost();
    expect(view.container.querySelector('[data-add-runtime-model-select]')).toBeNull();
  });

  it('hides "More" while only one profile fits, and shows the ones that fit under it otherwise', async () => {
    const one: MachineData = {
      ...DATA,
      profiles: LayeredProfileCatalogSchema.parse({ ...PROFILES, profiles: [profile({ name: 'Default' })] }),
    };
    expect(
      (await mountHost({ data: one })).container.querySelector('[data-add-runtime-more]'),
      'one profile fits: nothing to choose',
    ).toBeNull();
    const view = await mountHost();
    const more = must(view.container.querySelector<HTMLDetailsElement>('[data-add-runtime-more]'), 'More');
    expect(more.open).toBe(false);
    expect(more.querySelector('summary')?.textContent).toBe('More');
    expect(await profilesOf(view.container)).toEqual(['Default', 'Claude hooks', 'Agent work', 'Review']);
    // It opens on the profile a runtime like it has.
    expect(profileShown(view.container)).toBe('Default');
  });

  it('E14, P7: only profiles that apply to the login’s tool are offered, and a pick is what is sent', async () => {
    const calls: Call[] = [];
    const view = await mountHost({ calls, routes: STAGED_ROUTES() });
    await pickLogin(view.container, 'codex');
    expect(await profilesOf(view.container)).not.toContain('Claude hooks');
    expect(await profilesOf(view.container)).toContain('Default');
    const scoped: MachineData = {
      ...DATA,
      profiles: LayeredProfileCatalogSchema.parse({
        ...PROFILES,
        profiles: [
          profile({ name: 'Claude work', scope: { kind: 'scoped', scope: 'claude-code' } }),
          profile({ name: 'Claude play', scope: { kind: 'scoped', scope: 'claude-code' } }),
          profile({ name: 'Codex work', scope: { kind: 'scoped', scope: 'codex' } }),
          profile({ name: 'Old mix', scope: { kind: 'mixed', sentence: "Profile Old mix can't be both." } }),
        ],
      }),
    };
    const other = await mountHost({ data: scoped, calls, routes: STAGED_ROUTES(scoped) });
    expect(await profilesOf(other.container)).toEqual(['Claude work', 'Claude play']);
    await pickProfile(other.container, 'Claude play');
    await click(other.container, '[data-change-submit]');
    await waitFor(other.container, '[data-add-runtime]');
    expect(proposed(calls).at(-1)).toMatchObject({ change: { profile: 'Claude play' } });
  });

  it('cannot be sent while no profile applies to the login’s tool', async () => {
    const view = await mountHost({ data: NO_PROFILES });
    expect(view.container.querySelector('[data-add-runtime-more]')).toBeNull();
    expect(submit(view.container).disabled).toBe(true);
  });
});

describe('Add runtime: Create', () => {
  const made = (data: MachineData, name: string, over: Partial<Parameters<typeof runtime>[0]>) =>
    withRuntime(data, runtime({ ...over, name }));

  it('adds the runtime with exactly what was chosen, re-reads, and tells the page which one it made', async () => {
    const calls: Call[] = [];
    const reloads: string[] = [];
    const finishes: string[] = [];
    const after = made(DATA, 'claude-default-2', { profile: 'Default' });
    const view = await mountHost({ calls, reloads, finishes, after, routes: STAGED_ROUTES(after) });
    await click(view.container, '[data-change-submit]');
    await waitFor(view.container, '[data-add-runtime]');
    await settle();
    // Two runtimes on one login are two rows: nothing to ask, and the form says so by sending it.
    expect(proposed(calls)).toEqual([
      {
        change: {
          kind: 'runtime.put',
          name: 'claude-default-2',
          label: 'Claude · personal 4',
          credential: 'claude-personal',
          profile: 'Default',
          create: true,
          addAnother: true,
        },
      },
    ]);
    expect(reloads).toEqual(['reload']);
    // A ready login: nothing more to do, so there is no "made" panel, and the page leaves the form.
    expect(view.container.querySelector('[data-add-runtime-done]')).toBeNull();
    expect(finishes).toEqual(['finish']);
  });

  it('says to sign in first, and what it added, when the login needs it, and leaves on Done', async () => {
    const finishes: string[] = [];
    const after = made(SIGN_IN_NEEDED, 'claude-default-2', {
      label: 'Work Claude',
      credential: { id: 'claude-work', store: 'ferretry', status: 'needs_sign_in' },
    });
    const view = await mountHost({ data: SIGN_IN_NEEDED, finishes, after, routes: STAGED_ROUTES(after) });
    await pickLogin(view.container, 'claude-work', SIGN_IN_NEEDED);
    await click(view.container, '[data-change-submit]');
    await waitFor(view.container, '[data-add-runtime-done]');
    const done = text(view.container, '[data-add-runtime-done]');
    expect(done).toContain('is added');
    expect(done).toContain('Sign in to its login before you start a ferret on it.');
    expect(done).toContain('Work Claude is added');
    expect(done).not.toContain('claude-default');
    expect(finishes).toEqual([]);
    await click(view.container, '[data-add-runtime-finish]');
    expect(finishes).toEqual(['finish']);
  });

  it('R3-M1: a rolled-back apply names the file that stayed, and the form does not say the runtime is made', async () => {
    const reloads: string[] = [];
    const view = await mountHost({
      reloads,
      routes: { ...READS(), [PROPOSE]: (call: Call) => stagedFrom(call), [APPLY]: ROLLED_BACK },
    });
    await click(view.container, '[data-change-submit]');
    await waitFor(view.container, '[data-change-refusal]');
    const alert = must(view.container.querySelector('[data-change-refusal]'), 'alert');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toStartWith('This change was not applied: the fleet apply failed and was rolled back.');
    expect(alert.textContent).toContain(LANDED_FILE);
    expect(alert.textContent).toContain('put that file back as it was, or delete it if it did not exist before');
    expect(alert.textContent).not.toContain('remove that file');
    expect(view.container.querySelector('[data-add-runtime-done]')).toBeNull();
    expect(reloads).toEqual([]);
  });

  it('R3-M1: a rollback-incomplete apply names the paths left partly changed and says the machine needs a look', async () => {
    const reloads: string[] = [];
    const view = await mountHost({
      reloads,
      routes: { ...READS(), [PROPOSE]: (call: Call) => stagedFrom(call), [APPLY]: ROLLBACK_INCOMPLETE },
    });
    await click(view.container, '[data-change-submit]');
    await waitFor(view.container, '[data-change-refusal]');
    const said = text(view.container, '[data-change-refusal]');
    expect(said).toContain('could not be fully put back');
    expect(said).toContain('needs a look');
    expect(said).toContain(UNRESTORED_PATH);
    expect(said).toContain(BACKUP_PATH);
    expect(said).toContain(LANDED_FILE);
    expect(reloads).toEqual([]);
  });

  it('a refusal is one sentence on the form, and nothing moves on until it works', async () => {
    let refuse = true;
    const reloads: string[] = [];
    const finishes: string[] = [];
    const view = await mountHost({
      reloads,
      finishes,
      routes: {
        ...READS(),
        [PROPOSE]: (call: Call) =>
          refuse
            ? refusal('This change conflicts with the setup on this machine.', 409, 'fleet_change_conflict')
            : stagedFrom(call),
        [APPLY]: APPLIED,
      },
    });
    await click(view.container, '[data-change-submit]');
    await waitFor(view.container, '[data-change-refusal]');
    expect(text(view.container, '[data-change-refusal]')).toBe('This change conflicts with the setup on this machine.');
    expect(reloads).toEqual([]);
    expect(finishes).toEqual([]);
    refuse = false;
    await click(view.container, '[data-change-submit]');
    await settle();
    expect(reloads).toEqual(['reload']);
    expect(finishes).toEqual(['finish']);
  });
});

describe('Add runtime: a login that drives both CLIs', () => {
  const runsAt = (container: ParentNode): string | undefined =>
    harnessesOf(container).find(key => harnessRadio(container, key).checked);

  it('is offered once, with a radio for each tool it drives, none chosen beforehand', async () => {
    const view = await mountHost({ data: DUAL_DATA });
    expect(await loginsOf(view.container)).toEqual(['Claude · personal', 'API key']);
    await pickLogin(view.container, 'deepseek', DUAL_DATA);
    expect(harnessesOf(view.container)).toEqual(['claude-code', 'codex']);
    expect(runsAt(view.container)).toBeUndefined();
    expect(text(view.container, '[data-add-runtime-part="harness"] legend')).toBe('Harness: pick one');
    // Nothing can be added until the person picked one.
    expect(submit(view.container).disabled).toBe(true);
    await click(view.container, '[data-add-runtime-harness="claude-code"] input');
    expect(submit(view.container).disabled).toBe(false);
  });

  it('never offers Ferretry’s own agent, though the machine and the login have it', async () => {
    const own = ['ferretry-free', 'ferretry-strict'] as const;
    const tools = [
      ...machine({}).tools,
      ...own.map(harness => ({ harness, label: harness, installed: true })),
    ] as unknown as MachineView['tools'];
    const withOwn: MachineData = {
      ...DUAL_DATA,
      credentials: credentialsOf(CREDENTIALS.logins[0] as unknown as Record<string, unknown>, {
        ...DUAL,
        harnesses: ['claude-code', ...own],
      }),
    };
    const view = await mountHost({ data: withOwn, machine: machine({ tools }) });
    await pickLogin(view.container, 'deepseek', withOwn);
    expect(harnessesOf(view.container)).toEqual(['claude-code']);
  });

  it('says under each harness what it is', async () => {
    const view = await mountHost({ data: DUAL_DATA });
    await pickLogin(view.container, 'deepseek', DUAL_DATA);
    const about = (key: string) =>
      text(view.container, `[data-add-runtime-harness="${key}"] [data-add-runtime-harness-about]`);
    expect([about('claude-code'), about('codex')]).toEqual(['Anthropic’s coding agent.', 'OpenAI’s coding agent.']);
  });

  it('follows the harness chosen: the profiles that fit it, the name it is offered, and the harness it sends', async () => {
    const calls: Call[] = [];
    const view = await mountHost({ data: DUAL_DATA, calls, routes: STAGED_ROUTES(DUAL_DATA) });
    await pickLogin(view.container, 'deepseek', DUAL_DATA);
    await click(view.container, '[data-add-runtime-harness="claude-code"] input');
    expect(view.container.querySelector('[data-add-runtime-more]'), 'one profile fits Claude Code').toBeNull();
    expect(nameInput(view.container).value).toBe('API key');
    await click(view.container, '[data-add-runtime-harness="codex"] input');
    expect(runsAt(view.container)).toBe('codex');
    expect(await profilesOf(view.container)).toEqual(['Default', 'Codex work']);
    expect(nameInput(view.container).value).toBe('API key');
    await pickProfile(view.container, 'Codex work');
    await click(view.container, '[data-change-submit]');
    await settle();
    expect(proposed(calls)).toMatchObject([
      { change: { kind: 'runtime.put', credential: 'deepseek', profile: 'Codex work', harness: 'codex' } },
    ]);
  });

  it('chooses nothing on a login that has a runtime already, and picking Claude Code there is not called a duplicate', async () => {
    const made = runtime({
      name: 'claude-deepseek',
      harness: 'claude-code',
      profile: 'Default',
      credential: { id: 'deepseek', store: 'environment', status: 'ready' },
    });
    const derived = (own: boolean): MachineData =>
      withRuntime(
        {
          ...DUAL_DATA,
          credentials: credentialsOf(CREDENTIALS.logins[0] as unknown as Record<string, unknown>, {
            ...DUAL,
            ...(own ? {} : { usedByDerived: ['claude-deepseek'] }),
          }),
        },
        made,
      );
    // Ferretry made the Claude Code runtime itself, and it runs Claude Code.
    const view = await mountHost({ data: derived(false) });
    await pickLogin(view.container, 'deepseek', derived(false));
    expect(runsAt(view.container)).toBeUndefined();
    await click(view.container, '[data-add-runtime-harness="claude-code"] input');
    expect(runsAt(view.container)).toBe('claude-code');
    expect(nameInput(view.container).value).not.toBe('');
    expect(view.container.querySelector('[data-add-runtime-duplicate]')).toBeNull();
    expect(submit(view.container).disabled).toBe(false);

    // The same runtime made by the person.
    const own = await mountHost({ data: derived(true) });
    await pickLogin(own.container, 'deepseek', derived(true));
    expect(runsAt(own.container)).toBeUndefined();
  });

  it('draws one harness, and no choice, for a login that drives one CLI', async () => {
    const view = await mountHost();
    expect(harnessesOf(view.container)).toEqual(['claude-code']);
  });
});

describe('Add runtime: the page that holds the form', () => {
  it('leaves for the list on the way back, and on Done once it is made', async () => {
    const finishes: string[] = [];
    const view = await mountHost({ finishes });
    await click(view.container, '[data-page-back]');
    expect(finishes).toEqual(['finish']);
  });
});
