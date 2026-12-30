/**
 * The Warden's first-run page: shown in the setup rail (never skipped for a file the default wrote), each card says what it is for,
 * nothing that costs money is picked, the Jev key is asked ON the page (Voice on or off) and goes to the secret store only, the LLM card
 * picks an account, a small model by name and a daily limit, Skip is never a dead end, a change the machine may hold is said, and the
 * one quiet offer records its answer. No real key anywhere: the made-up one below must appear in no file, log or patch.
 */
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { WardenStepPage, type WardenStepDeps } from '../../../../app/features/onboarding/warden-step-page.tsx';
import type { PickerAccount } from '../../../../app/lib/account-picker.ts';
import type { JevStored } from '../../../../app/lib/jev-key.ts';
import type { SetupAnswerRead } from '../../../../app/lib/setup-answer.ts';
import type { WardenConfigPatch, WardenConfigView } from '../../../../app/wire.ts';
import type { WardenSetupAnswer } from '../../../../contract/setup-answer.ts';
import { fakeWardenClient } from '../../../support/app/clients.ts';
import { recordedStep } from '../../../support/app/step-host.ts';
import { wardenConfig } from '../../../support/app/warden.ts';

/** A made-up key: it is typed in the field and must never be found anywhere afterwards. */
const FAKE_KEY = 'fake-jev-key-0123456789-abcdef';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});
const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

/** What `GET /v1/config/file` really returns for `warden.yaml` (core/kernel/host/config/routes.ts). */
const fileReply = (exists: boolean) => ({ exists });

/** What the daemon client throws for `403 grant_step_up_required` (a message that is raw wire text, never shown). */
const stepUpRefusal = (): Error =>
  Object.assign(new Error('grant_step_up_required: this act needs a recent passkey'), {
    status: 403,
    code: 'grant_step_up_required',
  });

const MODELS = [
  { id: 'larch-large', label: 'Larch Large', available: true, tier: 'best' as const, efforts: [] },
  { id: 'larch-mid', label: 'Larch Mid', available: true, tier: 'balanced' as const, efforts: [] },
  { id: 'larch-small', label: 'Larch Small', available: true, tier: 'fast' as const, efforts: [] },
];
const account = (id: string, over: Partial<PickerAccount> = {}): PickerAccount => ({
  id,
  wrapper: id,
  displayName: id === 'larch-work' ? 'Work' : 'Home',
  toolName: 'Made-up Code',
  kind: 'made-up',
  credentialId: `${id}-login`,
  defaultModel: 'larch-large',
  models: MODELS,
  available: true,
  unavailableReason: null,
  ...over,
});

interface Scene {
  readonly exists?: boolean;
  /** The machine reports the file as unreadable (it does not check and no good older copy is in effect: it runs on its fail-closed $0.01). */
  readonly badFile?: boolean;
  /** The Jev key as the secret store says; a test may change it between reads with `setStored`. */
  readonly stored?: JevStored;
  readonly accounts?: readonly PickerAccount[] | 'off';
  readonly answer?: SetupAnswerRead | 'unreadable';
  readonly config?: Parameters<typeof wardenConfig>[0];
  readonly unreadable?: boolean;
  readonly held?: readonly string[];
  readonly refuse?: string | Error;
  readonly stepUpOnce?: boolean;
  readonly offer?: boolean;
  readonly keyUrl?: string;
  /** The machine never answers the save: the page's own wait is shortened to `saveWaitMs`. */
  readonly hang?: boolean;
  /** The save answers only when this settles. */
  readonly slow?: Promise<void>;
  readonly saveWaitMs?: number;
  readonly noticeMs?: number;
  /** What the machine says about the passkey before a press; absent: the page asks nothing. */
  readonly passkeyAsked?: boolean;
}

const open = async (scene: Scene = {}) => {
  const patches: WardenConfigPatch[] = [];
  const options: { nameJevKey?: boolean }[] = [];
  const keys: string[] = [];
  const answers: WardenSetupAnswer[] = [];
  let stored: JevStored = scene.stored ?? 'missing';
  /** The key read answers only when this settles (set after the page has loaded: the save is still reading it when Skip is pressed). */
  let keyHold: Promise<void> | undefined;
  let refusals = 0;
  /** The file broke after the page had loaded. */
  let broke = false;
  let bad = scene.badFile === true;
  const closes: number[] = [];
  let config = wardenConfig({ accounts: [], ...(scene.config ?? {}) });
  const view = (extra: Partial<WardenConfigView> = {}): WardenConfigView => ({
    config,
    accounts: [],
    warnings: [],
    jevKey: stored === 'not_named' ? 'not_named' : 'named',
    ...(bad || broke ? { unreadable: true as const } : {}),
    ...extra,
  });
  const deps: WardenStepDeps = {
    client: fakeWardenClient({
      config: async () => view(),
      updateConfig: async (patch, opts) => {
        if (scene.hang === true) return new Promise<never>(() => undefined);
        // Only a turning-on waits for the passkey; the rules never do.
        if (scene.slow !== undefined && (patch.layers?.jev === true || patch.layers?.llm === true)) await scene.slow;
        // As the real client: a request whose signal aborted while the passkey was awaited is not sent when the yes comes.
        opts?.signal?.throwIfAborted();
        if (scene.refuse !== undefined && !(scene.stepUpOnce === true && refusals > 0)) {
          refusals += 1;
          throw typeof scene.refuse === 'string' ? new Error(scene.refuse) : scene.refuse;
        }
        patches.push(patch);
        options.push({ ...(opts?.nameJevKey === undefined ? {} : { nameJevKey: opts.nameJevKey }) });
        if (opts?.nameJevKey === true) stored = 'set';
        config = { ...config, layers: { ...config.layers, ...(patch.layers ?? {}) } };
        return view({ ...(scene.held === undefined ? {} : { held: [...scene.held] }) });
      },
    }),
    readFile: async () => {
      if (scene.unreadable === true) throw new Error('The file could not be read.');
      return fileReply(scene.exists ?? false);
    },
    readKey: async () => {
      if (keyHold !== undefined) await keyHold;
      return stored;
    },
    putKey: async value => {
      keys.push(value);
      stored = 'not_named';
    },
    ...(scene.keyUrl === undefined ? {} : { keyUrl: scene.keyUrl }),
    ...(scene.saveWaitMs === undefined ? {} : { saveWaitMs: scene.saveWaitMs }),
    ...(scene.noticeMs === undefined ? {} : { noticeMs: scene.noticeMs }),
    ...(scene.passkeyAsked === undefined
      ? {}
      : {
          readPasskeyAsked: async () => ({
            asked: scene.passkeyAsked === true,
            seen: 'governed=true host=false steppedUp=false',
          }),
        }),
    readAccounts: async () => scene.accounts ?? [account('larch-work'), account('larch-home')],
    readAnswer: async () => scene.answer ?? 'none',
    writeAnswer: async answer => void answers.push(answer),
  };
  const run = recordedStep();
  const page = await mount(
    scene.offer === true ? (
      <WardenStepPage deps={deps} offer={{ onClose: () => void closes.push(1) }} />
    ) : (
      <WardenStepPage deps={deps} step={run.host} />
    ),
  );
  mounted.push(page);
  await settle();
  return {
    page,
    run,
    patches,
    options,
    keys,
    answers,
    closed: () => closes.length,
    breakFile: () => {
      broke = true;
    },
    fixFile: () => {
      broke = false;
      bad = false;
    },
    holdKey: (hold: Promise<void>) => {
      keyHold = hold;
    },
    setStored: (next: JevStored) => {
      stored = next;
    },
  };
};

const pick = async (page: Mounted, id: string): Promise<void> => {
  await interact(() => must(page.container.querySelector<HTMLInputElement>(`input[value="${id}"]`), id).click());
  await settle();
};

const typeKey = async (page: Mounted, value: string): Promise<void> => {
  const input = must(page.container.querySelector<HTMLInputElement>('[data-warden-key] input'), 'the key field');
  await interact(() => {
    const setter = must(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set, 'a value setter');
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const press = async (page: Mounted, label: string): Promise<void> => {
  const all = [...page.container.querySelectorAll<HTMLButtonElement>('button')];
  // The button named exactly, else the first that holds the words ("Save" is also inside "Save the key").
  const button = all.find(each => each.textContent === label) ?? all.find(each => each.textContent?.includes(label));
  await interact(() => must(button, `the ${label} button`).click());
  await settle();
};

const boxes = (page: Mounted): readonly HTMLButtonElement[] => [
  ...page.container.querySelectorAll<HTMLButtonElement>('[data-warden-llm] .wd-llm__field button'),
];

describe('the Warden step page: what it asks and when', () => {
  it('is shown even when warden.yaml already exists, because a person has not answered (the default writes that file too)', async () => {
    const { page, run } = await open({ exists: true });
    expect(run.events).toEqual(['ready', 'commit']);
    expect(page.container.querySelector('[data-onboarding-step]')).not.toBeNull();
  });

  it('is skipped as already set only when a person answered: saved, skipped or declined', async () => {
    for (const answer of ['saved', 'skipped', 'declined'] as const) {
      const { run, page } = await open({ answer });
      expect(run.events, answer).toEqual(['skip:already-set']);
      expect(page.container.querySelector('[data-onboarding-step]'), answer).toBeNull();
    }
  });

  it('shows the page when the record cannot be read (an unreadable record is not an answer)', async () => {
    const { run } = await open({ answer: 'unreadable' });
    expect(run.events).toEqual(['ready', 'commit']);
  });

  it('says so, and offers no card, when the file cannot be read, rather than treat it as missing', async () => {
    const { page, run, patches } = await open({ unreadable: true });
    expect(page.container.querySelector('[role="alert"]')?.textContent).toContain('could not be read');
    expect(page.container.querySelectorAll('[data-choice]').length).toBe(0);
    expect(patches).toEqual([]);
    expect(run.events).toEqual(['commit', 'ready']);
    await interact(() => must(page.container.querySelector<HTMLButtonElement>('button'), 'try again').click());
    await settle();
    expect(run.events).toEqual(['commit', 'ready', 'commit', 'ready']);
  });

  it('says what each card is FOR in one line, marks the full one Recommended, and picks nothing that costs money', async () => {
    const { page, run, patches } = await open();
    const ids = [...page.container.querySelectorAll('[data-choice]')].map(card => card.getAttribute('data-choice'));
    expect(ids).toEqual(['rules', 'jev', 'llm']);
    const text = page.container.textContent ?? '';
    expect(text).toContain('stands still');
    expect(text).toContain('Jev tells a stuck ferret from a slow one');
    expect(text).toContain('finds out why and gets it going');
    expect(page.container.querySelectorAll('[data-badge]').length).toBe(1);
    expect(page.container.querySelector('[data-choice="llm"] [data-badge]')?.textContent).toBe('Recommended');
    expect(page.container.querySelector('[data-selected="true"]')?.getAttribute('data-choice')).toBe('rules');
    // Each card is one sentence and its price (the machine's own limits).
    expect(text).toContain('Rules see that a ferret stands still. Free.');
    expect(text).toContain('Jev tells a stuck ferret from a slow one. Up to $0.50 a day.');
    expect(text).toContain('The LLM Warden finds out why and gets it going. Up to $2 a day.');
    expect(text).not.toContain('Cheap AI check');
    expect(text).not.toContain('AI look at the rest');
    // The free answer has no key row, no account and no held line.
    expect(page.container.querySelector('[data-warden-key]')).toBeNull();
    expect(page.container.querySelector('[data-warden-llm]')).toBeNull();
    expect(page.container.querySelector('[data-warden-held]')).toBeNull();
    expect(run.events).toEqual(['ready', 'commit']);
    expect(patches).toEqual([]);
  });

  it('names the limits the machine has, not the defaults, on the cards', async () => {
    const { page } = await open({ config: { caps: { ...wardenConfig().caps, jevUsdPerDay: 1.25 } } });
    expect(page.container.textContent).toContain('Up to $1.25 a day.');
  });

  it('opens with Rules only ticked and NO paid card picked, on a machine with no file and with one', async () => {
    for (const exists of [false, true]) {
      const { page, patches } = await open({ exists });
      expect(page.container.querySelectorAll('[data-selected="true"]').length).toBe(1);
      expect(page.container.querySelector('[data-selected="true"]')?.getAttribute('data-choice')).toBe('rules');
      expect(page.container.querySelector('[data-choice="llm"]')?.getAttribute('data-selected')).not.toBe('true');
      expect(page.container.querySelector('[data-warden-key]')).toBeNull();
      expect(patches).toEqual([]);
    }
  });

  it('opens on the card the settings already spell, never a paid one that was not chosen', async () => {
    const { page } = await open({ config: { layers: { jev: true, llm: false } } });
    expect(page.container.querySelector('[data-selected="true"]')?.getAttribute('data-choice')).toBe('jev');
  });

  it('writes nothing for a pick; Next writes only the layers (the file is there) and records the answer as saved', async () => {
    const { page, run, patches, answers } = await open({ exists: true, stored: 'set' });
    await pick(page, 'jev');
    expect(patches).toEqual([]);
    await interact(() => run.runCommit());
    expect(patches).toEqual([{ layers: { jev: true, llm: false } }]);
    expect(answers).toEqual(['saved']);
    expect(run.events.filter(event => event === 'done' || event.startsWith('busy'))).toEqual([]);
  });

  it('writes the switch too when there is no file yet', async () => {
    const { run, patches } = await open({ exists: false });
    await interact(() => run.runCommit());
    expect(patches).toEqual([{ enabled: true, layers: { jev: false, llm: false } }]);
  });
});

describe('the Jev key on the page', () => {
  it('is asked for a Jev or an LLM answer only, with where to get one and what is sent, and no link into Settings', async () => {
    const { page } = await open({ keyUrl: 'https://keys.example.test/jev' });
    expect(page.container.querySelector('[data-warden-key]')).toBeNull();
    await pick(page, 'jev');
    const row = must(page.container.querySelector('[data-warden-key]'), 'the key row');
    expect(row.textContent).toContain('Get a Jev key from TypeSafe AI');
    expect(row.querySelector('a')?.getAttribute('href')).toBe('https://keys.example.test/jev');
    // The long words about what is sent fold away behind one line.
    expect(row.querySelector('[data-warden-sends] summary')?.textContent).toBe('What is sent?');
    expect(row.querySelector('[data-warden-sends]')?.textContent).toContain(
      'the last lines of its screen and a short note from the Warden go to TypeSafe AI (Jev), with every stored secret masked',
    );
    expect(row.textContent).toContain('stays in Ferretry’s safe on this machine');
    expect(row.textContent).toContain('never in a file');
    expect(row.querySelector('input')?.getAttribute('placeholder')).toBe('Paste the key');
    expect(row.querySelector('input')?.getAttribute('type')).toBe('password');
    await pick(page, 'llm');
    expect(page.container.querySelector('[data-warden-key]')).not.toBeNull();
    await pick(page, 'rules');
    expect(page.container.querySelector('[data-warden-key]')).toBeNull();
  });

  it('draws the same row whether Voice is on or off (the page does not ask Voice)', async () => {
    // The page has no Voice dependency at all: the key is read from the secret store and written to it.
    const { page } = await open();
    await pick(page, 'jev');
    expect(page.container.querySelector('[data-warden-key] form')).not.toBeNull();
  });

  it('files a typed key in the secret store once, empties the field, and reads that a key is saved', async () => {
    const { page, keys } = await open();
    await pick(page, 'jev');
    await typeKey(page, FAKE_KEY);
    await press(page, 'Save the key');
    expect(keys).toEqual([FAKE_KEY]);
    // The key is saved, so the field is gone and nothing of the key is left on the page.
    expect(page.container.querySelector('[data-warden-key] input')).toBeNull();
    expect(page.container.querySelector('[data-warden-key-saved]')).not.toBeNull();
    expect(page.container.textContent).not.toContain(FAKE_KEY);
    expect(page.container.innerHTML).not.toContain(FAKE_KEY);
  });

  it('refuses a key that is too short to be a whole one, and says why', async () => {
    const { page, keys } = await open();
    await pick(page, 'jev');
    await typeKey(page, 'short');
    expect(page.container.textContent).toContain('looks too short');
    expect(keys).toEqual([]);
  });

  it('says a saved key is there and names it in the SAME write as the answer: one call, never a second write', async () => {
    const { page, run, patches, options, keys } = await open();
    await pick(page, 'jev');
    await typeKey(page, FAKE_KEY);
    await press(page, 'Save the key');
    expect(page.container.querySelector('[data-warden-key-saved]')?.textContent).toContain('A key is saved');
    await interact(() => run.runCommit());
    expect(keys.length).toBe(1);
    expect(patches).toEqual([{ enabled: true, layers: { jev: true, llm: false } }]);
    expect(options).toEqual([{ nameJevKey: true }]);
  });

  it('never lets the key reach a patch, the file text, the page or the console, whatever is pressed', async () => {
    const logged: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(name =>
      spyOn(console, name).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' '))),
    );
    try {
      const { page, run, patches, options, keys } = await open({ exists: true });
      await pick(page, 'llm');
      await typeKey(page, FAKE_KEY);
      await press(page, 'Save the key');
      await interact(() => run.runCommit());
      await press(page, 'Skip');
      expect(keys).toEqual([FAKE_KEY]);
      expect(JSON.stringify(patches)).not.toContain(FAKE_KEY);
      expect(JSON.stringify(options)).not.toContain(FAKE_KEY);
      expect(JSON.stringify(run.events)).not.toContain(FAKE_KEY);
      expect(page.container.innerHTML).not.toContain(FAKE_KEY);
      expect(logged.join('\n')).not.toContain(FAKE_KEY);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('asks ONCE, before writing, when no key is saved; the next Next says yes, and a Skip never asks', async () => {
    const { page, run, patches } = await open();
    await pick(page, 'jev');
    await expect(interact(() => run.runCommit())).rejects.toThrow('Jev stays off until a key is there');
    expect(patches).toEqual([]);
    await interact(() => run.runCommit());
    expect(patches).toEqual([{ enabled: true, layers: { jev: true, llm: false } }]);
  });

  it('asks again after a new pick, and not at all once a key was saved meanwhile', async () => {
    const { page, run, patches, setStored, options } = await open();
    await pick(page, 'jev');
    await expect(interact(() => run.runCommit())).rejects.toThrow('Jev stays off until a key is there');
    setStored('not_named');
    await interact(() => run.runCommit());
    expect(patches).toEqual([{ enabled: true, layers: { jev: true, llm: false } }]);
    expect(options).toEqual([{ nameJevKey: true }]);
  });

  it('does not ask when the secret store cannot be read (unknown is not missing)', async () => {
    const { page, run, patches } = await open({ stored: 'unknown' });
    await pick(page, 'jev');
    expect(page.container.textContent).toContain('could not be read');
    await interact(() => run.runCommit());
    expect(patches.length).toBe(1);
  });

  it('points at the page’s own Skip in the question, and the question says nothing about a row elsewhere', async () => {
    const { page, run } = await open();
    await pick(page, 'jev');
    await expect(interact(() => run.runCommit())).rejects.toThrow('press Skip');
  });
});

describe('the LLM Warden: account, small model, daily limit', () => {
  it('offers the accounts this machine has, suggests the small model by name, and the default limit', async () => {
    const { page } = await open({ stored: 'set' });
    await pick(page, 'llm');
    const [accountBox, modelBox] = boxes(page);
    expect(boxes(page).length).toBe(2);
    expect(accountBox?.textContent).toContain('Work');
    expect(modelBox?.textContent).toContain('Larch Small (suggested: small)');
    expect(must(page.container.querySelector<HTMLInputElement>('[data-warden-llm] input'), 'limit').value).toBe('2');
  });

  it('never suggests the largest model: with only a large one the suggestion is the account’s own default', async () => {
    const onlyLarge = [MODELS[0]!];
    const { page } = await open({ stored: 'set', accounts: [account('larch-work', { models: onlyLarge })] });
    await pick(page, 'llm');
    expect(boxes(page)[1]?.textContent).toContain('This account’s own default');
  });

  it('writes the account, the model and the limit it was given, and only those keys', async () => {
    const { page, run, patches, answers } = await open({ exists: true, stored: 'set' });
    await pick(page, 'llm');
    const limit = must(page.container.querySelector<HTMLInputElement>('[data-warden-llm] input'), 'limit');
    await interact(() => {
      const setter = must(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set, 'setter');
      setter.call(limit, '3.50');
      limit.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() => run.runCommit());
    expect(patches).toEqual([
      {
        layers: { jev: true, llm: true },
        accounts: [{ agent: 'larch-work', model: 'larch-small' }],
        caps: { investigationUsdPerDay: 3.5 },
      },
    ]);
    expect(answers).toEqual(['saved']);
  });

  it('keeps the other accounts and does not rewrite a limit that did not change', async () => {
    const { page, run, patches } = await open({
      exists: true,
      stored: 'set',
      config: { accounts: [{ agent: 'larch-home' }] },
    });
    await pick(page, 'llm');
    await interact(() => run.runCommit());
    // The machine's own first account stands (never swapped for the suggestion); only the layers change.
    expect(patches).toEqual([{ layers: { jev: true, llm: true } }]);
  });

  it('refuses a limit that is not a number, with the reason, and writes nothing', async () => {
    const { page, run, patches } = await open({ stored: 'set' });
    await pick(page, 'llm');
    const limit = must(page.container.querySelector<HTMLInputElement>('[data-warden-llm] input'), 'limit');
    await interact(() => {
      const setter = must(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set, 'setter');
      setter.call(limit, 'lots');
      limit.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(page.container.querySelector('[data-warden-llm] [role="alert"]')?.textContent).toContain(
      'number of dollars',
    );
    await expect(interact(() => run.runCommit())).rejects.toThrow('number of dollars');
    expect(patches).toEqual([]);
  });

  it('on a machine with no account that can run: no suggestion, a plain line, and Skip is the way on', async () => {
    const { page, run, patches } = await open({ stored: 'set', accounts: [] });
    await pick(page, 'llm');
    expect(page.container.querySelector('[data-warden-llm="none"]')?.textContent).toContain('no account that can run');
    expect(boxes(page)).toEqual([]);
    await expect(interact(() => run.runCommit())).rejects.toThrow('Press Skip');
    expect(patches).toEqual([]);
    await press(page, 'Skip');
    expect(patches).toEqual([{ enabled: true, layers: { jev: false, llm: false } }]);
  });

  it('treats a machine whose Runtimes is off like one with no account', async () => {
    const { page } = await open({ accounts: 'off' });
    await pick(page, 'llm');
    expect(page.container.querySelector('[data-warden-llm="none"]')).not.toBeNull();
  });

  it('skips an account that cannot run now', async () => {
    const { page } = await open({
      accounts: [account('larch-work', { available: false, unavailableReason: 'signed out' }), account('larch-home')],
    });
    await pick(page, 'llm');
    expect(boxes(page)[0]?.textContent).toContain('Home');
    expect(boxes(page)[0]?.textContent).not.toContain('Work');
  });
});

describe('a change the machine may hold for the owner', () => {
  it('says so in one plain line for a paid card, and not for the free one', async () => {
    const { page } = await open({ exists: true });
    expect(page.container.querySelector('[data-warden-held]')).toBeNull();
    await pick(page, 'jev');
    expect(page.container.querySelector('[data-warden-held]')?.textContent).toContain('can wait for your OK');
    expect(page.container.querySelector('[data-warden-held]')?.textContent).toContain('goes on with what it has');
  });

  it('says what the kernel HELD in the footer line, once, and the next Next goes on without writing again', async () => {
    const { page, run, patches } = await open({ stored: 'set', held: ['the daily limit is raised.'] });
    await pick(page, 'jev');
    await expect(interact(() => run.runCommit())).rejects.toThrow(
      'Waiting for your approval: the daily limit is raised.',
    );
    expect(patches.length).toBe(1);
    await interact(() => run.runCommit());
    expect(patches.length).toBe(1);
  });

  it('a refused write leaves nothing written: the error shown, and Next tries the write again', async () => {
    const { page, run, patches } = await open({ stored: 'set', refuse: 'The machine refused the write.' });
    await pick(page, 'jev');
    await expect(interact(() => run.runCommit())).rejects.toThrow('refused the write');
    await expect(interact(() => run.runCommit())).rejects.toThrow('refused the write');
    expect(patches).toEqual([]);
  });

  it('says the passkey sentence and offers the unlock when the save was refused for want of the step-up', async () => {
    const { page, run, patches } = await open({ stored: 'set', refuse: stepUpRefusal(), stepUpOnce: true });
    await pick(page, 'jev');
    await expect(interact(() => run.runCommit())).rejects.toThrow('Part of this page needs you to confirm it’s you.');
    await settle();
    expect(must(page.container.querySelector('[data-warden-unlock] button'), 'unlock').textContent).toBe(
      'Confirm it’s you',
    );
    expect(page.container.textContent).not.toContain('grant_step_up_required');
    await interact(() =>
      must(page.container.querySelector<HTMLButtonElement>('[data-warden-unlock] button'), 'unlock').click(),
    );
    await settle();
    expect(patches).toEqual([{ enabled: true, layers: { jev: true, llm: false } }]);
    expect(run.events.slice(-4)).toEqual(['busy:Saving…', 'busy:null', 'done', 'next']);
  });
});

describe('the passkey is said BEFORE the press', () => {
  it('says at once, on a paid choice, that saving asks for the passkey and where to go without one', async () => {
    const { page } = await open({ passkeyAsked: true });
    expect(page.container.querySelector('[data-warden-passkey-ahead]')).toBeNull();
    await pick(page, 'jev');
    await settle();
    const said = page.container.querySelector('[data-warden-passkey-ahead]')?.textContent ?? '';
    expect(said).toContain('ask for your passkey');
    expect(said).toContain('add one in Settings');
    expect(said).toContain('Skip for now');
    await pick(page, 'rules');
    expect(page.container.querySelector('[data-warden-passkey-ahead]')).toBeNull();
  });

  it('says nothing when no passkey will be asked, or when that cannot be read', async () => {
    for (const passkeyAsked of [false, undefined]) {
      const { page } = await open(passkeyAsked === undefined ? {} : { passkeyAsked });
      await pick(page, 'llm');
      await settle();
      expect(page.container.querySelector('[data-warden-passkey-ahead]')).toBeNull();
    }
  });
});

describe('a save that waits for the machine (a passkey sheet, or no passkey at all)', () => {
  it('says at once what it may be waiting for and shows it on Next, then takes both away when the answer comes', async () => {
    let release: () => void = () => undefined;
    const { page, run, patches } = await open({ noticeMs: 5, slow: new Promise<void>(resolve => (release = resolve)) });
    await pick(page, 'jev');
    await typeKey(page, FAKE_KEY);
    await press(page, 'Save the key');
    // The save is NOT held inside one act scope: React keeps a state change made inside an open act until it ends.
    const pending = run.runCommit();
    await interact(() => new Promise(resolve => setTimeout(resolve, 40)));
    const said = page.container.querySelector('[data-warden-waiting]')?.textContent ?? '';
    expect(said).toContain('Waiting for the machine');
    expect(said).toContain('passkey');
    expect(said).toContain('Skip for now');
    expect(run.events.some(event => event.startsWith('busy:Waiting for the machine'))).toBe(true);
    release();
    await interact(() => pending);
    expect(page.container.querySelector('[data-warden-waiting]')).toBeNull();
    expect(run.events.at(-1)).toBe('busy:null');
    expect(patches).toHaveLength(1);
  });

  it('a refusal for want of a passkey says the way out and offers Confirm it’s you', async () => {
    const { page, run } = await open({
      refuse: Object.assign(new Error('grant_step_up_required: this act needs a recent passkey'), {
        status: 403,
        code: 'grant_step_up_required',
      }),
    });
    await pick(page, 'jev');
    await typeKey(page, FAKE_KEY);
    await press(page, 'Save the key');
    // Cancel in the shell's passkey dialog returns the machine's refusal AT ONCE (never the 30 s bound): Next is back, and a second press is a fresh try.
    // (At once is proved by this row ending inside the test's own time limit; a unit row holds no speed limit.)
    await expect(interact(() => run.runCommit())).rejects.toThrow('add one in Settings, or press Skip for now');
    await settle();
    expect(page.container.querySelector('[data-warden-unlock] button')?.textContent).toBe('Confirm it’s you');
    expect(page.container.textContent).toContain('Nothing is saved yet. Press Next to try again, or Skip for now.');
    await expect(interact(() => run.runCommit())).rejects.toThrow('add one in Settings, or press Skip for now');
  });
});

describe('a save the machine never answers', () => {
  it('says so on the page and gives Next back, instead of a button that stays dark', async () => {
    const { page, run } = await open({ saveWaitMs: 30, hang: true });
    await pick(page, 'jev');
    await typeKey(page, FAKE_KEY);
    await press(page, 'Save the key');
    await expect(interact(() => run.runCommit())).rejects.toThrow('did not answer in time');
    expect(page.container.textContent).not.toContain(FAKE_KEY);
    // The next press is a fresh try, not the same stuck one.
    await expect(interact(() => run.runCommit())).rejects.toThrow('did not answer in time');
  });
});

describe('Skip is never a dead end', () => {
  it('on a machine WITHOUT a warden.yaml records skipped, writes the free answer and goes on, with no question and no key', async () => {
    const { page, run, patches, answers } = await open({ exists: false });
    await pick(page, 'llm');
    await press(page, 'Skip');
    expect(patches).toEqual([{ enabled: true, layers: { jev: false, llm: false } }]);
    expect(answers).toEqual(['skipped']);
    expect(run.events.slice(-2)).toEqual(['done', 'next']);
  });

  it('on a machine WITH a warden.yaml writes the record alone: what the file says stays', async () => {
    const { page, run, patches, answers } = await open({
      exists: true,
      stored: 'set',
      config: { enabled: false, layers: { jev: true, llm: true } },
    });
    await press(page, 'Skip');
    expect(patches).toEqual([]);
    expect(answers).toEqual(['skipped']);
    expect(run.events.slice(-2)).toEqual(['done', 'next']);
  });

  it('(a) pressed while the save still reads the key: nothing is sent, so no passkey is asked for what was skipped', async () => {
    let release: () => void = () => undefined;
    const { page, run, patches, answers, holdKey } = await open({ exists: true, stored: 'set' });
    await pick(page, 'jev');
    holdKey(new Promise<void>(resolve => (release = resolve)));
    const pending = run.runCommit().catch(() => undefined);
    await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
    await press(page, 'Skip');
    expect(answers).toEqual(['skipped']);
    expect(run.events.slice(-2)).toEqual(['done', 'next']);
    release();
    await interact(() => pending);
    await settle();
    expect(patches).toEqual([]);
    expect(answers).toEqual(['skipped']);
  });

  it('(b) pressed while the write waits for a passkey: the late yes sends nothing, and nothing is written back', async () => {
    let release: () => void = () => undefined;
    const { page, run, patches, answers } = await open({
      exists: true,
      stored: 'set',
      slow: new Promise<void>(resolve => (release = resolve)),
    });
    await pick(page, 'jev');
    const pending = run.runCommit().catch(() => undefined);
    await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
    await press(page, 'Skip');
    expect(answers).toEqual(['skipped']);
    expect(run.events.slice(-2)).toEqual(['done', 'next']);
    release();
    await interact(() => pending);
    await settle();
    expect(patches).toEqual([]);
    expect(answers).toEqual(['skipped']);
  });

  it('past the 30 s wait, Skip still ends the attempt: the late yes sends nothing, and a second Next never makes two writes', async () => {
    let release: () => void = () => undefined;
    const { page, run, patches, answers } = await open({
      exists: true,
      stored: 'set',
      saveWaitMs: 30,
      slow: new Promise<void>(resolve => (release = resolve)),
    });
    await pick(page, 'jev');
    await expect(interact(() => run.runCommit())).rejects.toThrow('did not answer in time');
    await press(page, 'Skip');
    expect(answers).toEqual(['skipped']);
    release();
    await settle();
    expect(patches).toEqual([]);
    expect(answers).toEqual(['skipped']);
  });

  it('a second Next after the wait ends the first attempt: one write, not two', async () => {
    let release: () => void = () => undefined;
    const { page, run, patches } = await open({
      exists: true,
      stored: 'set',
      saveWaitMs: 30,
      slow: new Promise<void>(resolve => (release = resolve)),
    });
    await pick(page, 'jev');
    await expect(interact(() => run.runCommit())).rejects.toThrow('did not answer in time');
    const second = run.runCommit().catch(() => undefined);
    release();
    await interact(() => second);
    await settle();
    expect(patches).toEqual([{ layers: { jev: true, llm: false } }]);
  });

  it('Skip with no file and a save still open writes the rules once, the same before and after the 30 s, and never the paid layers', async () => {
    for (const saveWaitMs of [5000, 30]) {
      let release: () => void = () => undefined;
      const { page, run, patches, answers } = await open({
        stored: 'set',
        saveWaitMs,
        slow: new Promise<void>(resolve => (release = resolve)),
      });
      await pick(page, 'jev');
      const pending = run.runCommit().catch(() => undefined);
      // The page's own wait (30 ms in this scene) is over after two short turns; no single wait here is long.
      await interact(() => new Promise(resolve => setTimeout(resolve, 40)));
      await interact(() => new Promise(resolve => setTimeout(resolve, 40)));
      await press(page, 'Skip');
      await settle();
      expect(answers).toEqual(['skipped']);
      release();
      await interact(() => pending);
      await settle();
      expect(patches.every(patch => patch.layers?.jev !== true && patch.layers?.llm !== true)).toBe(true);
      expect(answers).toEqual(['skipped']);
    }
  });

  it('(c) leaving the page is no no: a Save pressed and the page closed still lands, and nothing is undone', async () => {
    let release: () => void = () => undefined;
    const { page, run, patches, answers } = await open({
      exists: true,
      stored: 'set',
      slow: new Promise<void>(resolve => (release = resolve)),
    });
    await pick(page, 'jev');
    const pending = run.runCommit().catch(() => undefined);
    await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
    await page.unmount();
    mounted.length = 0;
    release();
    await pending;
    expect(patches).toEqual([{ layers: { jev: true, llm: false } }]);
    expect(answers).toEqual(['saved']);
  });
});

describe('a machine that already has settings', () => {
  const own = (over: Partial<Scene> = {}): Scene => ({
    exists: true,
    stored: 'set',
    config: { layers: { jev: true, llm: true }, accounts: [{ agent: 'larch-home', model: 'larch-mid' }] },
    ...over,
  });

  it('opens on the account and the model that stand, never the first usable one, and saves untouched with no write', async () => {
    const { page, run, patches, answers } = await open(own());
    const [accountBox, modelBox] = boxes(page);
    expect(accountBox?.textContent).toContain('Home');
    expect(modelBox?.textContent).toContain('Larch Mid');
    await interact(() => run.runCommit());
    expect(patches).toEqual([]);
    expect(answers).toEqual(['saved']);
  });

  it('shows an account that cannot run now, says so, and does not swap it', async () => {
    const { page, run, patches } = await open(
      own({ accounts: [account('larch-work'), account('larch-home', { available: false })] }),
    );
    expect(page.container.querySelector('[data-warden-llm-kept]')?.textContent).toContain('cannot run now');
    await interact(() => run.runCommit());
    expect(patches).toEqual([]);
  });

  it('with the LLM on and an EMPTY list it keeps the machine’s default login: nothing is suggested over it, and untouched writes nothing', async () => {
    const { page, run, patches } = await open(own({ config: { layers: { jev: true, llm: true }, accounts: [] } }));
    expect(boxes(page)[0]?.textContent).toContain('This machine’s default login');
    await interact(() => run.runCommit());
    expect(patches).toEqual([]);
  });

  it('with Jev on and no account that can run, the no-account line says nothing is changed (a file is there)', async () => {
    const { page } = await open(own({ accounts: [], config: { layers: { jev: true, llm: false }, accounts: [] } }));
    await pick(page, 'llm');
    expect(page.container.querySelector('[data-warden-llm="none"]')?.textContent).toContain('nothing is changed');
    const fresh = await open({ accounts: [], stored: 'set' });
    await pick(fresh.page, 'llm');
    expect(fresh.page.container.querySelector('[data-warden-llm="none"]')?.textContent).toContain('goes on with rules');
  });

  it('a file that cannot be read shows the usual limits and says so, never the fail-closed one cent', async () => {
    const failClosed = { jevUsdPerDay: 0.01, investigationUsdPerDay: 0.01, maxInvestigationsPerHour: 1 };
    const { page } = await open({ exists: true, badFile: true, config: { caps: failClosed } });
    const text = page.container.textContent ?? '';
    expect(page.container.querySelector('[data-warden-unreadable]')?.textContent).toContain('cannot read warden.yaml');
    expect(text).not.toContain('$0.01');
    expect(text).toContain('Up to $0.50 a day.');
    expect(text).toContain('Up to $2 a day.');
  });

  it('a file that cannot be read is never written over: Next on a paid card sends nothing and says so, Skip still goes on', async () => {
    const failClosed = { jevUsdPerDay: 0.01, investigationUsdPerDay: 0.01, maxInvestigationsPerHour: 1 };
    const { page, run, patches, answers } = await open({
      exists: true,
      badFile: true,
      stored: 'set',
      config: { caps: failClosed },
    });
    await pick(page, 'jev');
    await expect(interact(() => run.runCommit())).rejects.toThrow('warden.yaml cannot be read');
    expect(patches).toEqual([]);
    expect(answers).toEqual([]);
    await press(page, 'Skip');
    await settle();
    expect(patches).toEqual([]);
    expect(answers).toEqual(['skipped']);
  });

  it('a file that breaks while the page is open is asked again at the press: a paid card and the free card send nothing', async () => {
    const { page, run, patches, breakFile } = await open({ exists: true, stored: 'set' });
    await pick(page, 'jev');
    breakFile();
    await expect(interact(() => run.runCommit())).rejects.toThrow('warden.yaml cannot be read');
    await pick(page, 'rules');
    await interact(() => run.runCommit()).catch(() => undefined);
    expect(patches).toEqual([]);
  });

  it('a file that was fixed after the page loaded: the first press reads the page anew and sends nothing, the second press saves', async () => {
    const failClosed = { jevUsdPerDay: 0.01, investigationUsdPerDay: 0.01, maxInvestigationsPerHour: 1 };
    const { page, run, patches, fixFile } = await open({
      exists: true,
      badFile: true,
      stored: 'set',
      config: { caps: failClosed },
    });
    await pick(page, 'jev');
    fixFile();
    await expect(interact(() => run.runCommit())).rejects.toThrow('can be read again');
    await settle();
    expect(patches).toEqual([]);
    expect(page.container.querySelector('[data-warden-unreadable]')).toBeNull();
    // The words stand on the page itself after the redraw, not only in the frame's note.
    expect(page.container.textContent).toContain('your choice is cleared. Choose again, then press Next.');
    await pick(page, 'jev');
    await interact(() => run.runCommit());
    expect(patches.length).toBe(1);
  });

  it('Skip on a machine that had no file, when a broken one came meanwhile, records the answer alone', async () => {
    const { page, patches, answers, breakFile } = await open({ exists: false });
    await pick(page, 'jev');
    breakFile();
    await press(page, 'Skip');
    await settle();
    expect(patches).toEqual([]);
    expect(answers).toEqual(['skipped']);
  });

  it('the page keeps room under its last line always, and more after a refused press, so the footer and the frame’s note never cover Skip', async () => {
    const failClosed = { jevUsdPerDay: 0.01, investigationUsdPerDay: 0.01, maxInvestigationsPerHour: 1 };
    const { page, run } = await open({ exists: true, badFile: true, stored: 'set', config: { caps: failClosed } });
    expect(page.container.querySelector('[data-warden-room]')).not.toBeNull();
    expect(page.container.querySelector('[data-warden-room][data-refused]')).toBeNull();
    await pick(page, 'jev');
    await expect(interact(() => run.runCommit())).rejects.toThrow('cannot be read');
    await settle();
    expect(page.container.querySelector('[data-warden-room][data-refused]')).not.toBeNull();
  });

  it('the passkey line is not said while the file cannot be read: nothing will be asked then', async () => {
    const failClosed = { jevUsdPerDay: 0.01, investigationUsdPerDay: 0.01, maxInvestigationsPerHour: 1 };
    const { page } = await open({
      exists: true,
      badFile: true,
      passkeyAsked: true,
      config: { caps: failClosed },
    });
    await pick(page, 'jev');
    await settle();
    expect(page.container.querySelector('[data-warden-passkey-ahead]')).toBeNull();
  });

  it('an unreadable file with nothing picked is left alone, and Next goes on writing nothing', async () => {
    const failClosed = { jevUsdPerDay: 0.01, investigationUsdPerDay: 0.01, maxInvestigationsPerHour: 1 };
    const { run, patches } = await open({ exists: true, badFile: true, config: { caps: failClosed } });
    await interact(() => run.runCommit());
    expect(patches).toEqual([]);
  });

  it('a file that is only missing caps (it reads fine) shows its own limits and no unreadable line', async () => {
    const { page } = await open({
      exists: true,
      config: { caps: { jevUsdPerDay: 0.5, investigationUsdPerDay: 2, maxInvestigationsPerHour: 6 } },
    });
    expect(page.container.querySelector('[data-warden-unreadable]')).toBeNull();
    expect(page.container.textContent).toContain('Up to $2 a day.');
  });

  it('with the LLM off, a machine with an empty list is still given the suggestion (the usual first choice)', async () => {
    const { page } = await open(own({ config: { layers: { jev: true, llm: false }, accounts: [] } }));
    await pick(page, 'llm');
    expect(boxes(page)[0]?.textContent).toContain('Work');
  });

  it('on a machine with a file the Skip button says it changes nothing; without a file it says rules only', async () => {
    const withFile = await open(own());
    expect(withFile.page.container.querySelector('[data-warden-actions] button')?.textContent).toBe(
      'Skip: change nothing',
    );
    const none = await open();
    await pick(none.page, 'jev');
    expect(none.page.container.querySelector('[data-warden-actions] button')?.textContent).toBe('Skip: rules only');
  });

  it('says that a file which switches the Warden off will be turned on by saving', async () => {
    const { page } = await open(own({ config: { enabled: false } }));
    expect(page.container.querySelector('[data-warden-off]')?.textContent).toContain('switched off');
  });
});

describe('the one quiet offer', () => {
  it('draws two ways out, Save and No thanks, no demo box, and no step footer is needed', async () => {
    const { page, run } = await open({ offer: true, exists: true });
    const labels = [...page.container.querySelectorAll('[data-warden-actions] button')].map(
      button => button.textContent,
    );
    expect(labels).toEqual(['Save', 'No thanks']);
    expect(page.container.querySelector('[data-warden-demo]')).toBeNull();
    expect(run.events).toEqual([]);
  });

  it('the setup page keeps its demo, and its Skip only where a paid card is picked', async () => {
    const { page } = await open();
    expect(page.container.querySelector('[data-warden-demo]')).not.toBeNull();
    expect(page.container.querySelector('[data-warden-actions]')).toBeNull();
    await pick(page, 'jev');
    expect(page.container.querySelector('[data-warden-actions] button')?.textContent).toBe('Skip: rules only');
  });

  it('No thanks records declined, writes nothing to warden.yaml and closes', async () => {
    const { page, patches, answers, closed } = await open({ offer: true, exists: true });
    await press(page, 'No thanks');
    expect(answers).toEqual(['declined']);
    expect(patches).toEqual([]);
    expect(closed()).toBe(1);
  });

  it('Save writes only its own keys over the file that is there, records saved and closes', async () => {
    const { page, patches, answers, closed } = await open({ offer: true, exists: true, stored: 'set' });
    await pick(page, 'jev');
    await press(page, 'Save');
    expect(patches).toEqual([{ layers: { jev: true, llm: false } }]);
    expect(answers).toEqual(['saved']);
    expect(closed()).toBe(1);
  });

  it('asks about a missing key in its own words, pointing at Save', async () => {
    const { page } = await open({ offer: true, exists: true });
    await pick(page, 'jev');
    await press(page, 'Save');
    expect(page.container.querySelector('[role="alert"]')?.textContent).toContain('Press Save again');
  });
});
