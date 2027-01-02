import { describe, expect, test } from 'bun:test';
import { type AskId, type AskRow, harnessPromptIdOfKey, harnessPromptKindOfKey } from '@ferretry/core-asks/contract/v2';
import type { PromptWaitRecord } from '../../../contract/index.ts';
import {
  GROUP_BUZZ_AGAIN_MS,
  HELPER_HOLD_MS,
  HOLD_MS,
  LOOK_AGAIN_MS,
  STAND_CAP_MS,
  PromptAsks,
  type PromptAsksPort,
  type PromptRecords,
  type PromptRoster,
} from '../../../daemon/prompts/adapters/prompt-asks.ts';
import { promptEntry, type PromptRead } from '../../../daemon/prompts/lib/prompt-wait.ts';

const permission = { id: '0123456789abcdef', tool: 'Bash', what: 'ls', question: 'Do you want to proceed?' };
/** The daemon's clock when a harness starts (see `harness`): a question recorded an hour earlier has long been held. */
const CLOCK_START = Date.UTC(2026, 11, 24, 17, 0, 0);
const LONG_AGO = new Date(CLOCK_START - 3_600_000).toISOString();
/** A later stand than {@link LONG_AGO}, still long past: the turn watch stored it for a question that came after another. */
const LATER = new Date(CLOCK_START - 1_800_000).toISOString();
const parked = (id = permission.id, since = LONG_AGO): PromptRead => ({
  turnState: 'needs-input',
  turnStateAt: since,
  permissionRequest: { ...permission, id },
});
const working: PromptRead = { turnState: 'working' };

/**
 * Asks v2 as far as prompt cards go, with its rules: a raise key names ONE ask for life (a closed card's key returns the
 * same id and is never reopened), and ids are machine-wide (`A<n>`), so no board decides where a task lands.
 */
function board(options: { failRaise?: () => boolean; failClose?: () => boolean } = {}) {
  const tasks = new Map<string, { id: AskId; open: boolean; draft: Draft }>();
  const raises: Draft[] = [];
  const opens: string[] = [];
  const closes: { ref: { ferret: string; id: AskId }; reason: string; entry: string | undefined }[] = [];
  let next = 0;
  // The entry is the key without its prefix and without the prompt id it ends in (`:<prompt id>`, read by the chat).
  const entryOf = (key: string | undefined): string =>
    /^conversation\.prompt:(?<entry>p:[a-z]+:[0-9a-f]{40})/u.exec(key ?? '')?.groups?.['entry'] ?? key ?? '';
  /** The tasks that were newly opened, by entry (a standing raise that only changes the wording opens none). */
  const opened: string[] = [];
  const port: PromptAsksPort = {
    raise: async (input, meta) => {
      if (options.failRaise?.() === true) throw new Error('asks is down');
      const draft: Draft = {
        key: String(meta.raiseKey),
        entry: entryOf(meta.raiseKey),
        kind: input.kind,
        subject: input.title,
        why: input.why,
        howToResolve: input.howToResolve,
        context: input.context,
        ferret: input.from,
        urgency: input.urgency,
        raisedBy: input.raisedBy,
      };
      raises.push(draft);
      const known = tasks.get(draft.entry);
      if (known !== undefined && meta.mode === 'standing' && known.open) {
        known.draft = draft;
        return known.id;
      }
      if (known !== undefined && !(meta.mode === 'standing' && !known.open)) return known.id;
      const id = `A${++next}` as AskId;
      tasks.set(draft.entry, { id, open: true, draft });
      opened.push(draft.entry);
      return id;
    },
    close: async (ref, input) => {
      if (options.failClose?.() === true) throw new Error('asks is down');
      for (const task of tasks.values())
        if (task.id === ref) {
          task.open = false;
          closes.push({
            ref: { ferret: task.draft.ferret ?? '', id: ref },
            reason: input.reason,
            entry: task.draft.entry,
          });
        }
    },
    find: async query => {
      opens.push(entryOf(query.key));
      const rows = [...tasks.values()]
        .filter(task => task.open && (query.key === undefined || task.draft.entry === entryOf(query.key)))
        .map(task => ({ id: task.id }) as AskRow);
      return { v: 1, entity: 'ask', rows, next: null, version: 0, indexedAt: '2026-12-09T00:00:00.000Z' };
    },
  };
  return { port, raises, closes, opens, opened, open: () => [...tasks.values()].filter(task => task.open) };
}

/** What a raise carried, as these tests read it. */
interface Draft {
  readonly key: string;
  readonly entry: string;
  readonly kind: string;
  readonly subject: string;
  readonly why: string;
  readonly howToResolve: string | undefined;
  readonly context: string | undefined;
  readonly ferret: string | undefined;
  readonly urgency: number | undefined;
  readonly raisedBy: string;
}

/** The records in memory, the way the plugin's state dir keeps them: they outlive any one `PromptAsks`. */
function records(): PromptRecords & { readonly files: Map<string, PromptWaitRecord>; readonly calls: string[] } {
  const files = new Map<string, PromptWaitRecord>();
  const calls: string[] = [];
  return {
    files,
    calls,
    list: async () => {
      calls.push('list');
      return [...files.keys()];
    },
    read: async ferret => files.get(ferret),
    write: async (ferret, record) => void files.set(ferret, record),
    remove: async ferret => void files.delete(ferret),
  };
}

const idle = (...ids: string[]): PromptRoster[] => ids.map(id => ({ id, state: 'idle' }));

function harness(options: Parameters<typeof board>[0] = {}, store = records(), leadAnswers = false) {
  const asks = board(options);
  const said: string[] = [];
  const reads: string[] = [];
  const state: { read: (ferret: string) => PromptRead | undefined | Error } = { read: () => parked() };
  /** The daemon's clock, in ms: a test moves it. */
  const clock = { ms: CLOCK_START };
  /** The ferrets that have a structured question open (it has its own card). */
  const questions = new Set<string>();
  const make = () =>
    new PromptAsks(
      asks.port,
      async ferret => {
        reads.push(ferret);
        const read = state.read(ferret);
        if (read instanceof Error) throw read;
        return read;
      },
      store,
      message => said.push(message),
      () => clock.ms,
      async ferret => questions.has(ferret),
      () => leadAnswers,
    );
  return { asks, said, reads, state, store, make, clock, questions, prompts: make() };
}

describe('a ferret parked on a prompt', () => {
  test('has one card raised for it, once however often it is looked at, and it is cleared when the wait ends', async () => {
    const { prompts, asks, state, store } = harness();

    await prompts.sweep(idle('f1'));
    await prompts.sweep(idle('f1'));

    expect(asks.raises).toHaveLength(1);
    expect(asks.open()).toHaveLength(1);
    expect(asks.raises[0]).toMatchObject({
      kind: 'task',
      subject: 'A ferret is waiting for permission',
      why: 'It cannot go on until it gets an answer.',
      context: 'Permission: Bash ls. Do you want to proceed?',
      ferret: 'f1',
      urgency: 2,
      raisedBy: 'daemon',
      entry: promptEntry('f1', { kind: 'permission', prompt: permission.id }, 1),
    });
    expect(asks.closes).toEqual([]);

    state.read = () => working;
    await prompts.sweep(idle('f1'));
    expect(asks.closes.map(close => `${close.ref.ferret} ${close.reason} ${close.entry}`)).toEqual([
      `f1 withdrawn ${asks.raises[0]!.entry}`,
    ]);
    expect(store.files.get('f1')).toMatchObject({ waiting: false, occurrence: 1 });
    expect(store.files.get('f1')?.ask).toBeUndefined();
  });

  test('says the ferret’s NAME in the card’s subject and never its id, and one short sentence of what to do', async () => {
    const { prompts, asks, state } = harness();
    const id = 'mxkpfrbl-1dcb94eb';
    state.read = () => ({
      turnState: 'needs-input',
      turnStateAt: LONG_AGO,
      dialog: { id: 'abc', title: 'Hooks need review' },
    });

    await prompts.sweep([{ id, name: 'zelda', state: 'idle' }]);

    expect(asks.raises).toHaveLength(1);
    expect(asks.raises[0]).toMatchObject({
      subject: 'Zelda is waiting for your choice',
      why: 'It cannot go on until it gets an answer.',
      howToResolve: 'Open its chat and answer there. Then this closes by itself.',
      context: 'Dialog: Hooks need review',
      ferret: id,
    });
    expect(asks.raises[0]?.subject).not.toContain(id);
    expect(asks.raises[0]?.why).not.toContain(id);
    // The kind rides in the entry, so Asks' chat panel can tell a dialog or permission card from a pane's own words.
    expect(asks.raises[0]?.entry).toMatch(/^p:dialog:[0-9a-f]{40}$/u);
  });

  test("the raise key ends in the prompt's own id, the identity the card reports, and Asks reads it back", async () => {
    const { prompts, asks, state } = harness();
    const dialog = { id: '0123456789abcdef', title: 'Hooks need review' };
    state.read = () => ({ turnState: 'needs-input', turnStateAt: LONG_AGO, dialog });
    await prompts.sweep(idle('f1'));
    // The permission prompt that follows the dialog comes after the turn moved on: a later stored instant.
    state.read = () => parked(permission.id, LATER);
    await prompts.sweep(idle('f1'));

    const [first, second] = asks.raises;
    expect(first!.key).toBe(`conversation.prompt:${first!.entry}:${dialog.id}`);
    expect(harnessPromptKindOfKey(first!.key)).toBe('dialog');
    expect(harnessPromptIdOfKey(first!.key)).toBe(dialog.id);
    // A dialog and then a permission prompt of one ferret are two waits, each named by its own prompt id.
    expect(harnessPromptKindOfKey(second!.key)).toBe('permission');
    expect(harnessPromptIdOfKey(second!.key)).toBe(permission.id);
  });

  test('says the display form of a callsign: "Derron", never "derron"', async () => {
    const { prompts, asks } = harness();

    await prompts.sweep([{ id: 'mxkpfrbl-1dcb94eb', name: 'derron', state: 'idle' }]);

    expect(asks.raises[0]?.subject).toBe('Derron is waiting for permission');
  });

  test('a ferret with no callsign and no usable title (its name is its id) is "A ferret", never the id', async () => {
    const { prompts, asks } = harness();
    const id = 'mxkpfrbl-1dcb94eb';

    await prompts.sweep([{ id, name: id, unnamed: true, state: 'idle' }]);

    expect(asks.raises[0]?.subject).toBe('A ferret is waiting for permission');
    expect(JSON.stringify(asks.raises[0]?.subject)).not.toContain(id);
  });

  test('a long id (Ferrets cuts a name to 64 characters) is no name either: "A ferret", never a piece of the id', async () => {
    for (const length of [64, 65, 120]) {
      const { prompts, asks } = harness();
      const id = `a${'b'.repeat(length - 1)}`;

      await prompts.sweep([{ id, name: id.slice(0, 64), unnamed: true, state: 'idle' }]);

      expect(asks.raises[0]?.subject).toBe('A ferret is waiting for permission');
    }
  });

  test('a ferret named from its title is called by that name, even a name that looks like an id', async () => {
    const { prompts, asks } = harness();

    await prompts.sweep([{ id: 'mxkpfrbl-1dcb94eb', name: 'Fix Dialog', state: 'idle' }]);

    expect(asks.raises[0]?.subject).toBe('Fix Dialog is waiting for permission');
  });

  test('falls back to "A ferret" when the roster carries no name, never the id', async () => {
    const { prompts, asks } = harness();

    await prompts.sweep([{ id: 'mxkpfrbl-1dcb94eb', state: 'idle' }]);

    expect(asks.raises[0]?.subject).toBe('A ferret is waiting for permission');
  });

  test('the same prompt again after a working turn is a new open card', async () => {
    const { prompts, asks, state } = harness();

    await prompts.sweep(idle('f1'));
    state.read = () => working;
    await prompts.sweep(idle('f1'));
    expect(asks.open()).toHaveLength(0);
    state.read = () => parked();
    prompts.changed('f1');
    await prompts.sweep(idle('f1'));

    expect(asks.open()).toHaveLength(1);
    expect(asks.open()[0]?.draft.entry).toBe(promptEntry('f1', { kind: 'permission', prompt: permission.id }, 2));
  });

  test('a changed prompt is a new card and the old one is closed', async () => {
    const { prompts, asks, state } = harness();

    await prompts.sweep(idle('f1'));
    // Another question after the turn moved on: the turn watch stored a later instant for it.
    state.read = () => parked('aaaaaaaaaaaaaaaa', LATER);
    await prompts.sweep(idle('f1'));

    expect(asks.open()).toHaveLength(1);
    expect(asks.closes).toHaveLength(1);
    expect(asks.open()[0]?.draft.entry).toBe(promptEntry('f1', { kind: 'permission', prompt: 'aaaaaaaaaaaaaaaa' }, 2));
  });

  test('keeps its card through a transient empty or failed reading, and recovers', async () => {
    const { prompts, asks, state, said } = harness();

    await prompts.sweep(idle('f1'));
    state.read = () => ({});
    await prompts.sweep(idle('f1'));
    state.read = () => undefined;
    await prompts.sweep(idle('f1'));
    state.read = () => new Error('state unreadable');
    await prompts.sweep(idle('f1'));
    await prompts.sweep(idle('f1'));
    expect(asks.open()).toHaveLength(1);
    expect(asks.closes).toEqual([]);
    expect(said).toHaveLength(1);

    state.read = () => parked();
    await prompts.sweep(idle('f1'));
    expect(asks.open()).toHaveLength(1);
    expect(asks.raises).toHaveLength(1);
    state.read = () => working;
    await prompts.sweep(idle('f1'));
    expect(asks.open()).toHaveLength(0);
  });

  test('two long prompts that share their first 239 characters get different cards', async () => {
    const { prompts, asks, state } = harness();
    const prefix = 'y'.repeat(300);

    state.read = () => ({ turnState: 'needs-input', turnStateAt: LONG_AGO, prompt: `${prefix} first` });
    await prompts.sweep(idle('f1'));
    state.read = () => ({ turnState: 'needs-input', turnStateAt: LATER, prompt: `${prefix} second` });
    await prompts.sweep(idle('f1'));

    expect(new Set(asks.raises.map(draft => draft.entry)).size).toBe(2);
    expect(asks.open()).toHaveLength(1);
    expect(asks.open()[0]?.draft.context).toBe(`${prefix} second`);
  });

  test('is not raised twice by a restart: a new sweeper finds the card the last one raised', async () => {
    const { prompts, asks, make } = harness();

    await prompts.sweep(idle('f1'));
    const restarted = make();
    await restarted.sweep(idle('f1'));
    await restarted.sweep(idle('f1'));

    expect(new Set(asks.raises.map(draft => draft.entry)).size).toBe(1);
    expect(asks.open()).toHaveLength(1);
  });

  test('is not raised twice when the daemon died between recording the wait and the card being recorded', async () => {
    let down = true;
    const { prompts, asks, make, store } = harness({ failRaise: () => down });

    await prompts.sweep(idle('f1'));
    expect(store.files.get('f1')).toMatchObject({ waiting: true, occurrence: 1 });
    expect(store.files.get('f1')?.ask).toBeUndefined();
    down = false;
    await make().sweep(idle('f1'));

    expect(asks.open()).toHaveLength(1);
    expect(store.files.get('f1')?.ask?.entry).toBe(asks.raises[0]!.entry);
  });

  test('a restart that finds the wait over closes the card the last run left', async () => {
    const { prompts, asks, make, state } = harness();

    await prompts.sweep(idle('f1'));
    state.read = () => working;
    await make().sweep(idle('f1'));

    expect(asks.open()).toHaveLength(0);
  });

  test('has its card closed when the ferret stops or goes away, and a stopped ferret is never read', async () => {
    const { prompts, asks, reads, store } = harness();

    await prompts.sweep(idle('f1', 'f2'));
    expect(asks.open()).toHaveLength(2);

    await prompts.sweep([{ id: 'f1', state: 'stopped' }, ...idle('f2')]);
    expect(asks.open().map(task => task.draft.ferret)).toEqual(['f2']);
    expect(store.files.get('f1')).toMatchObject({ waiting: false });

    await prompts.sweep([]);
    expect(asks.open()).toHaveLength(0);
    expect(store.files.has('f2')).toBe(false);
    expect(reads).toEqual(['f1', 'f2', 'f2']);
  });
});

describe('the work a look does', () => {
  test('is none when no ferret could be waiting and no card is owed: no pane is read, nothing is asked', async () => {
    const { prompts, asks, reads, store } = harness();
    const quiet: PromptRoster[] = [
      { id: 'a', state: 'working' },
      { id: 'b', state: 'starting' },
      { id: 'c', state: 'stopped' },
    ];

    await prompts.sweep(quiet);
    await prompts.sweep(quiet);

    expect(reads).toEqual([]);
    expect(asks.raises).toEqual([]);
    expect(asks.closes).toEqual([]);
    expect(store.calls).toEqual(['list']);
  });

  test('reads only an idle pane, and a ferret that is owed a card whatever it is doing now', async () => {
    const { prompts, reads, state } = harness();
    const roster: PromptRoster[] = [
      { id: 'a', state: 'working' },
      { id: 'b', state: 'idle' },
    ];

    await prompts.sweep(roster);
    expect(reads).toEqual(['b']);

    state.read = () => parked();
    await prompts.sweep([{ id: 'b', state: 'working' }]);
    expect(reads).toEqual(['b', 'b']);
  });

  test('a ferret that was idle at your turn, with no wait in it, is read but owed nothing', async () => {
    const { prompts, asks, state, store } = harness();
    state.read = () => ({ turnState: 'your-turn' });
    store.files.set('f1', { format: 1, key: 'permission:x', occurrence: 3, waiting: false });

    await prompts.sweep(idle('f1'));

    expect(asks.raises).toEqual([]);
    expect(asks.closes).toEqual([]);
    expect(store.files.get('f1')?.occurrence).toBe(3);
  });

  test('never asks Asks which cards are open while it holds their refs: it closes by them', async () => {
    const { prompts, asks, state } = harness();
    await prompts.sweep(idle('f1'));
    state.read = () => working;
    await prompts.sweep(idle('f1'));
    expect(asks.closes).toHaveLength(1);
    expect(asks.opens).toEqual([]);
  });
});

describe('a failing Asks or state', () => {
  test('a card that cannot be raised is said once, asked again by the next look, and does not stop the other ferrets', async () => {
    let attempts = 0;
    const { prompts, asks, said, state } = harness({ failRaise: () => ++attempts > 0 });
    state.read = ferret => (ferret === 'f1' ? new Error('pane unreadable') : parked());

    await prompts.sweep(idle('f1', 'f2'));
    await prompts.sweep(idle('f1', 'f2'));
    await prompts.sweep(idle('f1', 'f2'));

    expect(asks.open()).toEqual([]);
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('f1');
    expect(said[0]).toContain('pane unreadable');
    expect(said[1]).toContain('f2');
    expect(attempts).toBe(3);
  });

  test('a card that cannot be closed is said once and closed by the look that can', async () => {
    let down = false;
    const { prompts, asks, said, state } = harness({ failClose: () => down });
    await prompts.sweep(idle('f1'));
    state.read = () => working;
    down = true;
    await prompts.sweep(idle('f1'));
    await prompts.sweep(idle('f1'));
    await prompts.sweep(idle('f1'));
    expect(said).toHaveLength(1);
    expect(asks.open()).toHaveLength(1);

    down = false;
    await prompts.sweep(idle('f1'));
    expect(asks.open()).toHaveLength(0);
  });

  test('says it again once it worked in between', async () => {
    const { prompts, said, state } = harness();
    state.read = () => new Error('pane unreadable');

    await prompts.sweep(idle('f1'));
    state.read = () => ({ turnState: 'your-turn' }); // a POSITIVE reading: an unknown one is not "it worked"
    await prompts.sweep(idle('f1'));
    state.read = () => new Error('pane unreadable');
    prompts.changed('f1');
    await prompts.sweep(idle('f1'));

    expect(said).toHaveLength(2);
  });

  test('a ferret that stops being looked at while failing is forgotten, so its next failure is said', async () => {
    const { prompts, said, state } = harness();
    state.read = () => new Error('pane unreadable');

    await prompts.sweep(idle('f1'));
    await prompts.sweep([{ id: 'f1', state: 'working' }]);
    prompts.changed('f1');
    await prompts.sweep(idle('f1'));

    expect(said).toHaveLength(2);
  });

  test('records that cannot be read are said once, nothing is raised, and the next look tries again', async () => {
    const store = records();
    let broken = true;
    const read = store.read;
    store.read = async ferret => {
      if (broken) throw new Error('prompt-wait.json is damaged');
      return await read(ferret);
    };
    store.files.set('f1', { format: 1, key: 'permission:x', occurrence: 1, waiting: false });
    const { prompts, asks, said } = harness({}, store);

    await prompts.sweep(idle('f1'));
    await prompts.sweep(idle('f1'));
    expect(asks.raises).toEqual([]);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('damaged');

    broken = false;
    await prompts.sweep(idle('f1'));
    expect(asks.open()).toHaveLength(1);
    expect(store.files.get('f1')?.occurrence).toBe(2);
  });
});

describe('what a tick reads', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => `f${i}`);

  test('twenty idle your-turn ferrets with no events cost one reconciliation, then no read per tick', async () => {
    const { prompts, reads, state } = harness();
    state.read = () => ({ turnState: 'your-turn' });

    await prompts.sweep(idle(...twenty));
    expect(reads).toHaveLength(20);
    await prompts.sweep(idle(...twenty));
    await prompts.sweep(idle(...twenty));
    expect(reads).toHaveLength(20);
  });

  test('an event for one ferret is exactly one read, and only on the next sweep', async () => {
    const { prompts, reads, state } = harness();
    state.read = () => ({ turnState: 'your-turn' });
    await prompts.sweep(idle(...twenty));
    reads.length = 0;

    prompts.changed('f7');
    expect(reads).toEqual([]);
    await prompts.sweep(idle(...twenty));
    expect(reads).toEqual(['f7']);
    await prompts.sweep(idle(...twenty));
    expect(reads).toEqual(['f7']);
  });

  test('a changed ferret whose first reading is unknown (the real service returns {}) is read again until a positive reading', async () => {
    const { prompts, asks, reads, state, said } = harness();
    state.read = () => ({ turnState: 'your-turn' });
    await prompts.sweep(idle('f1', 'f2'));
    reads.length = 0;

    state.read = () => ({});
    prompts.changed('f1');
    await prompts.sweep(idle('f1', 'f2'));
    await prompts.sweep(idle('f1', 'f2'));
    expect(reads).toEqual(['f1', 'f1']); // one read per sweep, and no other ferret
    expect(asks.raises).toHaveLength(0);
    expect(said).toEqual([]); // an unknown reading is not a failure

    state.read = () => parked();
    await prompts.sweep(idle('f1', 'f2'));
    await prompts.sweep(idle('f1', 'f2'));
    expect(asks.raises).toHaveLength(1);
    expect(asks.open()).toHaveLength(1);
  });

  test('a positive empty reading ends the retry: no read per tick forever', async () => {
    const { prompts, reads, state } = harness();
    state.read = () => ({});
    prompts.changed('f1');
    await prompts.sweep(idle('f1'));
    state.read = () => ({ turnState: 'your-turn' });
    await prompts.sweep(idle('f1'));
    reads.length = 0;

    await prompts.sweep(idle('f1'));
    await prompts.sweep(idle('f1'));
    expect(reads).toEqual([]);
  });

  test('an unknown reading of a ferret nobody reported changed is not retried every tick', async () => {
    const { prompts, reads, state } = harness();
    state.read = () => ({});
    await prompts.sweep(idle('f1'));
    reads.length = 0;

    await prompts.sweep(idle('f1'));
    await prompts.sweep(idle('f1'));
    expect(reads).toEqual([]);
  });

  test('an event for a ferret that is working, stopped or unknown reads nothing', async () => {
    const { prompts, reads, state } = harness();
    state.read = () => ({ turnState: 'your-turn' });
    await prompts.sweep(idle('f1'));
    reads.length = 0;

    prompts.changed('f1');
    prompts.changed('gone');
    await prompts.sweep([
      { id: 'f1', state: 'working' },
      { id: 'f2', state: 'stopped' },
    ]);
    expect(reads).toEqual([]);
  });

  test('a ferret owed a card is read on every tick until the wait ends, and no other is', async () => {
    const { prompts, reads, state } = harness();
    state.read = () => ({ turnState: 'your-turn' });
    await prompts.sweep(idle('f1', 'f2'));
    state.read = ferret => (ferret === 'f1' ? parked() : { turnState: 'your-turn' });
    prompts.changed('f1');
    await prompts.sweep(idle('f1', 'f2'));
    reads.length = 0;

    await prompts.sweep(idle('f1', 'f2'));
    await prompts.sweep(idle('f1', 'f2'));
    expect(reads).toEqual(['f1', 'f1']);
  });

  test('an event that arrives while a sweep is looking is kept for the next sweep', async () => {
    const { prompts, reads, state } = harness();
    state.read = () => ({ turnState: 'your-turn' });
    await prompts.sweep(idle('f1', 'f2'));
    reads.length = 0;
    state.read = ferret => {
      if (ferret === 'f1') prompts.changed('f2');
      return { turnState: 'your-turn' };
    };

    prompts.changed('f1');
    await prompts.sweep(idle('f1', 'f2'));
    expect(reads).toEqual(['f1']);
    await prompts.sweep(idle('f1', 'f2'));
    expect(reads).toEqual(['f1', 'f2']);
  });

  test('a look that failed is asked again by the next tick without a new event', async () => {
    const { prompts, reads, state } = harness();
    await prompts.sweep(idle('f1'));
    reads.length = 0;
    state.read = () => new Error('pane unreadable');
    prompts.changed('f1');

    await prompts.sweep(idle('f1'));
    await prompts.sweep(idle('f1'));
    expect(reads).toEqual(['f1', 'f1']);
  });
});

describe('a card whose id was never saved', () => {
  /** Asks raised, then the id could not be saved: the record says waiting, with no task. */
  async function unsaved(options: Parameters<typeof board>[0] = {}) {
    const store = records();
    const write = store.write;
    let lose = true;
    store.write = async (ferret, record) => {
      if (lose && record.ask !== undefined) {
        lose = false;
        throw new Error('disk full');
      }
      await write(ferret, record);
    };
    const made = harness(options, store);
    made.prompts.changed('f1');
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.open()).toHaveLength(1);
    expect(store.files.get('f1')).toMatchObject({ waiting: true, occurrence: 1 });
    expect(store.files.get('f1')?.ask).toBeUndefined();
    return made;
  }

  test('is found by its raise key and closed, when the wait ends', async () => {
    const made = await unsaved();
    made.state.read = () => working;
    await made.prompts.sweep(idle('f1'));

    expect(made.asks.open()).toHaveLength(0);
    expect(made.asks.opens).toEqual([String(made.asks.raises[0]!.entry)]);
    expect(made.asks.closes.map(close => `${close.ref.ferret} ${close.ref.id} ${close.reason} ${close.entry}`)).toEqual(
      [`f1 A1 withdrawn ${made.asks.raises[0]!.entry}`],
    );
    expect(made.store.files.get('f1')).toMatchObject({ waiting: false, occurrence: 1 });
  });

  test('a wait that never raised anything closes nothing', async () => {
    const made = harness({ failRaise: () => true });
    made.prompts.changed('f1');
    await made.prompts.sweep(idle('f1'));
    expect(made.store.files.get('f1')).toMatchObject({ waiting: true });
    made.state.read = () => working;
    await made.prompts.sweep(idle('f1'));

    expect(made.asks.closes).toEqual([]);
    expect(made.store.files.get('f1')).toMatchObject({ waiting: false });
  });

  test('is found again when a failed lookup is retried', async () => {
    let down = true;
    const made = await unsaved();
    const find = made.asks.port.find;
    made.asks.port.find = async query => {
      if (down) throw new Error('asks is down');
      return await find(query);
    };
    made.state.read = () => working;
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.open()).toHaveLength(1);
    expect(made.said).toHaveLength(1);

    down = false;
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.open()).toHaveLength(0);
  });

  test('a steady tick never looks for it: only a record that is cleared does', async () => {
    const made = await unsaved();
    expect(made.asks.opens).toEqual([]);
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.opens).toEqual([]);
  });

  test('a record whose key names no wait is cleared without a lookup', async () => {
    const store = records();
    store.files.set('f1', { format: 1, key: 'nonsense', occurrence: 1, waiting: true });
    const made = harness({}, store);
    made.state.read = () => working;
    await made.prompts.sweep(idle('f1'));

    expect(made.asks.opens).toEqual([]);
    expect(store.files.get('f1')).toMatchObject({ waiting: false });
  });
});

describe('a raise that succeeded but whose id was never saved', () => {
  /** Asks raised and kept the task; the process lost the write that would have saved its id. */
  const losingFirstRefSave = (store: ReturnType<typeof records>): ReturnType<typeof records> => {
    const write = store.write;
    let armed = true;
    store.write = async (ferret, record) => {
      if (armed && record.ask !== undefined) {
        armed = false;
        throw new Error('lost before the ref was saved');
      }
      await write(ferret, record);
    };
    return store;
  };
  for (const [name, ferret, roster] of [['a ferret on its own', 'f1', idle('f1')]] as const) {
    test(`is closed when the wait ends: zero open, then one open on the next occurrence (${name})`, async () => {
      const { prompts, asks, state } = harness({}, losingFirstRefSave(records()));
      prompts.changed(ferret);
      await prompts.sweep(roster);
      expect(asks.open()).toHaveLength(1);

      state.read = () => working;
      await prompts.sweep(roster);
      expect(asks.open()).toHaveLength(0);

      state.read = () => parked();
      prompts.changed(ferret);
      await prompts.sweep(roster);
      expect(asks.open()).toHaveLength(1);
    });

    test(`is closed when the wait ends after a daemon restart (${name})`, async () => {
      const made = harness({}, losingFirstRefSave(records()));
      made.prompts.changed(ferret);
      await made.prompts.sweep(roster);
      expect(made.asks.open()).toHaveLength(1);

      const restarted = made.make();
      made.state.read = () => working;
      await restarted.sweep(roster);
      expect(made.asks.open()).toHaveLength(0);
      expect(made.asks.closes.map(close => close.ref.ferret)).toEqual([ferret]);
    });
  }

  test('is closed when its ferret goes away', async () => {
    const { prompts, asks, store } = harness({}, losingFirstRefSave(records()));
    prompts.changed('f1');
    await prompts.sweep(idle('f1'));
    expect(asks.open()).toHaveLength(1);

    await prompts.sweep([]);
    expect(asks.open()).toHaveLength(0);
    expect(store.files.has('f1')).toBe(false);
  });

  test('is closed when another prompt replaces its wait, and the new one is its own card', async () => {
    const { prompts, asks, state } = harness({}, losingFirstRefSave(records()));
    prompts.changed('f1');
    await prompts.sweep(idle('f1'));

    state.read = () => parked('aaaaaaaaaaaaaaaa', LATER);
    await prompts.sweep(idle('f1'));
    expect(asks.open()).toHaveLength(1);
    expect(asks.open()[0]?.draft.entry).toBe(promptEntry('f1', { kind: 'permission', prompt: 'aaaaaaaaaaaaaaaa' }, 2));
  });
});

describe('the ferrets that still owe a card', () => {
  test('are named by their record, so a sweep can be handed a stopped one without the whole ended fleet', async () => {
    const { prompts } = harness();
    expect(await prompts.owed()).toEqual([]);

    await prompts.sweep(idle('f1', 'f2'));
    expect(await prompts.owed()).toEqual(['f1', 'f2']);

    await prompts.sweep([{ id: 'f1', state: 'stopped' }, ...idle('f2')]);
    expect(await prompts.owed()).toEqual(['f2']);
  });

  test('are none while the records cannot be read, said once, and named again when they can', async () => {
    const store = records();
    store.files.set('f1', { waiting: true } as PromptWaitRecord);
    let broken = true;
    const { prompts, said } = harness(
      {},
      {
        ...store,
        list: async () => {
          if (broken) throw new Error('state folder unreadable');
          return await store.list();
        },
      },
    );

    expect(await prompts.owed()).toEqual([]);
    expect(said.join('\n')).toContain('state folder unreadable');
    broken = false;
    expect(await prompts.owed()).toEqual(['f1']);
  });
});

describe('a ferret parked whose announcement was lost', () => {
  const calm: PromptRead = { turnState: 'your-turn' };

  test('is found by the look at every idle ferret once a minute, and by no look in between', async () => {
    const made = harness();
    made.state.read = () => calm;
    await made.prompts.sweep(idle('f1', 'f2'));
    expect(made.reads).toEqual(['f1', 'f2']);

    // The question comes with no announcement at all.
    made.state.read = ferret => (ferret === 'f2' ? parked() : calm);
    made.clock.ms += LOOK_AGAIN_MS - 2_000;
    await made.prompts.sweep(idle('f1', 'f2'));
    expect(made.reads).toEqual(['f1', 'f2']);
    expect(made.asks.open()).toHaveLength(0);

    made.clock.ms += 2_000;
    await made.prompts.sweep(idle('f1', 'f2'));
    expect(made.reads).toEqual(['f1', 'f2', 'f1', 'f2']);
    expect(made.asks.open()).toHaveLength(1);
    expect(made.asks.raises[0]?.ferret).toBe('f2');
  });

  test('costs one read of each idle ferret a minute and nothing between: twenty idle ferrets, five minutes', async () => {
    const made = harness();
    made.state.read = () => calm;
    const ids = Array.from({ length: 20 }, (_, index) => `f${index}`);

    // A sweep every 2 s, as the question watch ticks.
    for (let tick = 0; tick < 150; tick += 1) {
      await made.prompts.sweep(idle(...ids));
      made.clock.ms += 2_000;
    }

    // The first sweep and one more each minute that passed: 1 + 4 looks of 20 ferrets in 300 s.
    expect(made.reads).toHaveLength(20 * 5);
  });

  test('looks again at once when the clock was set back, not when the old time comes round', async () => {
    const made = harness();
    made.state.read = () => calm;
    await made.prompts.sweep(idle('f1'));
    expect(made.reads).toEqual(['f1']);

    // An hour back: the next sweep is earlier than the last look. The question came with no announcement.
    made.clock.ms -= 3_600_000;
    made.state.read = () => parked(permission.id, new Date(made.clock.ms - 3_600_000).toISOString());
    await made.prompts.sweep(idle('f1'));

    expect(made.reads).toEqual(['f1', 'f1']);
    expect(made.asks.open()).toHaveLength(1);
  });

  test('looks only at a ferret that is idle: a working or stopped one is no look', async () => {
    const made = harness();
    made.state.read = () => parked();
    await made.prompts.sweep([
      { id: 'w', state: 'working' },
      { id: 's', state: 'stopped' },
    ]);
    made.clock.ms += LOOK_AGAIN_MS;
    await made.prompts.sweep([{ id: 'w', state: 'working' }]);

    expect(made.reads).toEqual([]);
  });
});

describe('a question is held for its first minute', () => {
  const asked = (afterMs: number, id = permission.id) => parked(id, new Date(CLOCK_START + afterMs).toISOString());

  test('a clock set back past the instant a wait began starts its minute again from now, never an hour from then', async () => {
    const made = harness();
    made.state.read = () => asked(0);
    made.prompts.changed('f1');
    made.clock.ms = CLOCK_START + 30_000;
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.raises).toEqual([]);

    // An hour back: the wait is held again from this instant.
    const back = CLOCK_START - 3_600_000;
    made.clock.ms = back;
    await made.prompts.sweep(idle('f1'));
    made.clock.ms = back + 59_000;
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.raises).toEqual([]);
    made.clock.ms = back + HOLD_MS;
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.raises).toHaveLength(1);
  });

  test('raises nothing before the minute is over, then one task, however often it is looked at', async () => {
    const made = harness();
    made.clock.ms = CLOCK_START + 1_000;
    made.state.read = () => asked(0);
    made.prompts.changed('f1');

    for (let second = 1; second < HOLD_MS / 1_000; second += 2) {
      made.clock.ms = CLOCK_START + second * 1_000;
      await made.prompts.sweep(idle('f1'));
      expect(made.asks.raises).toEqual([]);
    }
    // Held, but not forgotten: it is recorded as a wait, so every tick looks again.
    expect(made.store.files.get('f1')).toMatchObject({ waiting: true });
    expect(made.reads.length).toBeGreaterThanOrEqual(HOLD_MS / 2_000);

    made.clock.ms = CLOCK_START + HOLD_MS;
    await made.prompts.sweep(idle('f1'));
    await made.prompts.sweep(idle('f1'));

    expect(made.asks.raises).toHaveLength(1);
    expect(made.asks.open()).toHaveLength(1);
  });

  test('a screen that /model opened: none at 30 seconds, exactly one at 90, and none any more after Esc', async () => {
    const made = harness();
    const since = new Date(CLOCK_START).toISOString();
    const dialog = {
      id: 'aaaaaaaaaaaaaaaa',
      harness: 'claude',
      kind: 'other',
      title: 'Select model',
      options: [],
      escape: 'cancel',
    };
    made.state.read = () => ({ turnState: 'needs-input', turnStateAt: since, dialog });
    made.prompts.changed('f1');
    const openAt = async (second: number): Promise<number> => {
      for (; made.clock.ms < CLOCK_START + second * 1_000; made.clock.ms += 2_000) await made.prompts.sweep(idle('f1'));
      await made.prompts.sweep(idle('f1'));
      return made.asks.open().length;
    };

    expect(await openAt(30)).toBe(0);
    expect(await openAt(90)).toBe(1);
    expect(made.asks.opened).toHaveLength(1);

    made.state.read = () => ({ turnState: 'your-turn' });
    expect(await openAt(92)).toBe(0);
    expect(made.asks.opened).toHaveLength(1);
  });

  test('makes no task at all when the question is answered inside the minute (the Warden answered it)', async () => {
    const made = harness();
    made.state.read = () => asked(0);
    made.prompts.changed('f1');
    made.clock.ms = CLOCK_START + 10_000;
    await made.prompts.sweep(idle('f1'));

    made.state.read = () => working;
    made.clock.ms = CLOCK_START + 20_000;
    await made.prompts.sweep(idle('f1'));
    made.clock.ms = CLOCK_START + 5 * HOLD_MS;
    await made.prompts.sweep(idle('f1'));

    expect(made.asks.raises).toEqual([]);
    expect(made.asks.closes).toEqual([]);
    expect(made.store.files.get('f1')).toMatchObject({ waiting: false });
  });

  test('counts the minute from when the question came, not from a daemon restart', async () => {
    const made = harness();
    made.state.read = () => asked(0);
    made.prompts.changed('f1');
    made.clock.ms = CLOCK_START + 50_000;
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.raises).toEqual([]);

    // The daemon restarts at 50 s: the same question, the same records on disk, a new watch.
    const restarted = made.make();
    made.clock.ms = CLOCK_START + 52_000;
    await restarted.sweep(idle('f1'));
    expect(made.asks.raises).toEqual([]);
    made.clock.ms = CLOCK_START + HOLD_MS + 1_000;
    await restarted.sweep(idle('f1'));

    expect(made.asks.raises).toHaveLength(1);
  });

  test('gives a second question straight after the first its own minute', async () => {
    const made = harness();
    made.state.read = () => asked(0, 'aaaaaaaaaaaaaaaa');
    made.prompts.changed('f1');
    made.clock.ms = CLOCK_START + 5_000;
    await made.prompts.sweep(idle('f1'));

    // Another question while the first is still held and was never seen to end: the turn did not change, so its stored
    // instant is the first question's; the second stands from the moment it was first looked at.
    made.state.read = () => asked(0, 'bbbbbbbbbbbbbbbb');
    made.clock.ms = CLOCK_START + 40_000;
    await made.prompts.sweep(idle('f1'));
    made.clock.ms = CLOCK_START + HOLD_MS + 10_000;
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.raises).toEqual([]);

    made.clock.ms = CLOCK_START + 40_000 + HOLD_MS;
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.raises).toHaveLength(1);
  });
});

describe('a pane whose reading flips while the ferret stands in one needs-input', () => {
  const asked = (id: string) => parked(id, new Date(CLOCK_START).toISOString());

  test('is told at three minutes, whichever question stands, and keeps one task however often the reading flips after', async () => {
    const made = harness();
    made.prompts.changed('f1');
    // Another id every 40 s for five minutes (an unread screen, a read one, another id after a resize), the stand unchanged.
    for (let step = 0; step <= 7; step += 1) {
      made.clock.ms = CLOCK_START + step * 40_000;
      made.state.read = () => asked(step % 2 === 0 ? `aaaaaaaaaaaaaaa${step}` : `bbbbbbbbbbbbbbb${step}`);
      await made.prompts.sweep(idle('f1'));
      if (made.clock.ms - CLOCK_START < STAND_CAP_MS) expect(made.asks.raises).toEqual([]);
    }
    expect(made.asks.raises).toHaveLength(1);
    expect(made.asks.open()).toHaveLength(1);
    expect(made.asks.closes).toEqual([]);
    expect(made.asks.raises[0]?.subject).toContain('is waiting for permission');
  });

  test('keeps its one task across a restart when the same stand shows another id, and replaces it when the stand moved on', async () => {
    const made = harness();
    made.state.read = () => asked('aaaaaaaaaaaaaaaa');
    made.prompts.changed('f1');
    made.clock.ms = CLOCK_START + STAND_CAP_MS;
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.raises).toHaveLength(1);

    const restarted = made.make();
    made.state.read = () => asked('aaaaaaaaaaaaaaaa');
    await restarted.sweep(idle('f1'));
    made.state.read = () => asked('bbbbbbbbbbbbbbbb');
    await restarted.sweep(idle('f1'));
    expect(made.asks.open()).toHaveLength(1);
    expect(made.asks.closes).toEqual([]);

    made.state.read = () => parked('cccccccccccccccc', new Date(CLOCK_START + 10_000).toISOString());
    await restarted.sweep(idle('f1'));
    expect(made.asks.closes).toHaveLength(1);
    expect(made.asks.open()).toHaveLength(1);
  });
});

describe('the one fact "a lead can answer this kind of question" is false today', () => {
  test('a helper whose lead is live and not waiting is told after the first minute, like any ferret', async () => {
    const made = harness();
    made.state.read = ferret =>
      ferret === 'h1' ? parked(permission.id, new Date(CLOCK_START).toISOString()) : working;
    made.prompts.changed('h1');
    const crew: PromptRoster[] = [
      { id: 'lead', state: 'working' },
      { id: 'h1', state: 'idle', parent: 'lead' },
    ];
    made.clock.ms = CLOCK_START + 59_000;
    await made.prompts.sweep(crew);
    expect(made.asks.raises).toEqual([]);
    made.clock.ms = CLOCK_START + 61_000;
    await made.prompts.sweep(crew);
    expect(made.asks.raises).toHaveLength(1);
  });
});

describe('a helper whose lead can answer is held for five minutes (dormant: behind the one fact)', () => {
  const asked = (id = permission.id) => parked(id, new Date(CLOCK_START).toISOString());
  /** The lead and one helper; each state is the test's to move. */
  const crew = (lead: PromptRoster['state'] | 'gone' = 'working'): PromptRoster[] => [
    ...(lead === 'gone' ? [] : [{ id: 'lead', state: lead }]),
    { id: 'h1', state: 'idle', parent: 'lead' },
  ];
  const setup = () => {
    const made = harness({}, undefined, true);
    made.state.read = ferret => (ferret === 'h1' ? asked() : working);
    made.prompts.changed('h1');
    return made;
  };
  const at = (made: ReturnType<typeof setup>, ms: number) => {
    made.clock.ms = CLOCK_START + ms;
  };

  test('is told only after five minutes while its lead is live and not itself waiting, then once', async () => {
    const made = setup();
    for (const second of [10, 61, 120, 299]) {
      at(made, second * 1_000);
      await made.prompts.sweep(crew());
      expect(made.asks.raises).toEqual([]);
    }
    at(made, HELPER_HOLD_MS);
    await made.prompts.sweep(crew());
    await made.prompts.sweep(crew());
    expect(made.asks.raises).toHaveLength(1);
  });

  test('is held only a minute when its lead is stopped, or cannot be read (not in the roster)', async () => {
    const stopped = setup();
    at(stopped, HOLD_MS);
    await stopped.prompts.sweep(crew('stopped'));
    expect(stopped.asks.raises).toHaveLength(1);

    const gone = setup();
    at(gone, HOLD_MS - 1_000);
    await gone.prompts.sweep(crew('gone'));
    expect(gone.asks.raises).toEqual([]);
    at(gone, HOLD_MS);
    await gone.prompts.sweep(crew('gone'));
    expect(gone.asks.raises).toHaveLength(1);
  });

  test('is held only a minute when its lead is itself parked on the owner', async () => {
    const made = setup();
    made.state.read = ferret =>
      ferret === 'h1' || ferret === 'lead' ? asked(ferret === 'h1' ? permission.id : 'aaaaaaaaaaaaaaaa') : working;
    made.prompts.changed('lead');
    at(made, 5_000);
    await made.prompts.sweep([
      { id: 'lead', state: 'idle' },
      { id: 'h1', state: 'idle', parent: 'lead' },
    ]);
    at(made, HOLD_MS + 5_000);
    await made.prompts.sweep([
      { id: 'lead', state: 'idle' },
      { id: 'h1', state: 'idle', parent: 'lead' },
    ]);
    // Both wait on the owner: the lead's own task and the helper's, each after its minute.
    expect(made.asks.raises).toHaveLength(2);
  });

  test('is told at once when its lead ends meanwhile, if its question has stood for a minute', async () => {
    const made = setup();
    at(made, 10_000);
    await made.prompts.sweep(crew());
    at(made, 120_000);
    await made.prompts.sweep(crew());
    expect(made.asks.raises).toEqual([]);
    await made.prompts.sweep(crew('stopped'));
    expect(made.asks.raises).toHaveLength(1);
  });

  test('is told after five minutes when the lead starts waiting meanwhile only if a minute has passed (and at once then)', async () => {
    const made = setup();
    made.state.read = ferret => (ferret === 'h1' ? asked() : ferret === 'lead' ? asked('aaaaaaaaaaaaaaaa') : working);
    at(made, 10_000);
    await made.prompts.sweep(crew());
    expect(made.asks.raises).toEqual([]);
    made.prompts.changed('lead');
    at(made, 100_000);
    await made.prompts.sweep([
      { id: 'lead', state: 'idle' },
      { id: 'h1', state: 'idle', parent: 'lead' },
    ]);
    // The lead's own question is told after its minute too; the helper no longer waits five minutes behind a lead that waits itself.
    expect(made.asks.raises.map(draft => draft.ferret).sort()).toEqual(['h1', 'lead']);
  });

  test('counts the three minutes for a flipping screen from the end of the hold (five plus three)', async () => {
    const made = setup();
    for (const [second, id] of [
      [30, 'aaaaaaaaaaaaaaaa'],
      [200, 'bbbbbbbbbbbbbbbb'],
      [479, 'cccccccccccccccc'],
    ] as const) {
      made.state.read = ferret => (ferret === 'h1' ? asked(id) : working);
      at(made, second * 1_000);
      await made.prompts.sweep(crew());
      expect(made.asks.raises).toEqual([]);
    }
    made.state.read = ferret => (ferret === 'h1' ? asked('dddddddddddddddd') : working);
    at(made, 480_000);
    await made.prompts.sweep(crew());
    expect(made.asks.raises).toHaveLength(1);
  });
});

describe('several helpers of one lead that wait for the owner', () => {
  const asked = (id: string) => parked(id, new Date(CLOCK_START).toISOString());
  const helper = (id: string, lead = 'lead'): PromptRoster => ({ id, name: id, state: 'idle', parent: lead });
  const leadOf = (id = 'lead'): PromptRoster => ({ id, name: id === 'lead' ? 'atlas' : id, state: 'working' });
  /** The ferrets that stand on a question now: each reads as its own permission prompt. */
  const setup = (waiting: readonly string[]) => {
    const made = harness();
    const standing = new Set(waiting);
    made.state.read = ferret => (standing.has(ferret) ? asked(`${ferret.padEnd(16, '0')}`.slice(0, 16)) : working);
    made.clock.ms = CLOCK_START + HELPER_HOLD_MS;
    return { made, standing };
  };
  const sweepAll = async (made: ReturnType<typeof harness>, roster: PromptRoster[]) => {
    for (const ferret of roster) made.prompts.changed(ferret.id);
    await made.prompts.sweep(roster);
  };

  test('one helper alone keeps its own task', async () => {
    const { made } = setup(['maple']);
    await sweepAll(made, [leadOf(), helper('maple')]);
    expect(made.asks.open()).toHaveLength(1);
    expect(made.asks.open()[0]?.draft.subject).toBe('Maple is waiting for permission');
  });

  test('a helper already told alone gives its own task up when a second one joins: one open task for the lead, the first closed', async () => {
    const { made, standing } = setup(['maple']);
    const crew = [leadOf(), helper('maple'), helper('birch')];
    await sweepAll(made, crew);
    expect(made.asks.open().map(task => task.draft.subject)).toEqual(['Maple is waiting for permission']);

    standing.add('birch');
    await sweepAll(made, crew);
    expect(made.asks.open().map(task => task.draft.subject)).toEqual(['Atlas has 2 helpers waiting for you']);
    expect(made.asks.closes).toHaveLength(1);
  });

  test('two are ONE task for the lead: the lead and the number in the title, every helper with its question in the context, one buzz', async () => {
    const { made } = setup(['maple', 'birch']);
    await sweepAll(made, [leadOf(), helper('maple'), helper('birch')]);
    await sweepAll(made, [leadOf(), helper('maple'), helper('birch')]);
    expect(made.asks.open()).toHaveLength(1);
    const task = made.asks.open()[0]?.draft;
    expect(task?.key).toBe('conversation.prompt:g:lead');
    expect(task?.subject).toBe('Atlas has 2 helpers waiting for you');
    expect(task?.context?.split('\n')).toEqual([
      expect.stringContaining('- :birch — Permission: Bash ls. Do you want to proceed?'),
      expect.stringContaining('- :maple — Permission: Bash ls. Do you want to proceed?'),
    ]);
    expect(made.asks.opened).toEqual(['conversation.prompt:g:lead']);
  });

  test('a later helper changes the wording in place, silently', async () => {
    const { made, standing } = setup(['maple', 'birch']);
    await sweepAll(made, [leadOf(), helper('maple'), helper('birch')]);
    standing.add('oak');
    made.clock.ms += 60_000;
    await sweepAll(made, [leadOf(), helper('maple'), helper('birch'), helper('oak')]);
    expect(made.asks.open()).toHaveLength(1);
    expect(made.asks.open()[0]?.draft.subject).toBe('Atlas has 3 helpers waiting for you');
    expect(made.asks.opened).toHaveLength(1);
    expect(made.asks.closes).toEqual([]);
  });

  test('a later helper buzzes again only when ten minutes have passed since the last buzz', async () => {
    const { made, standing } = setup(['maple', 'birch']);
    await sweepAll(made, [leadOf(), helper('maple'), helper('birch')]);
    standing.add('oak');
    made.clock.ms += GROUP_BUZZ_AGAIN_MS;
    await sweepAll(made, [leadOf(), helper('maple'), helper('birch'), helper('oak')]);
    expect(made.asks.opened).toHaveLength(2);
    expect(made.asks.open()).toHaveLength(1);
    expect(made.asks.open()[0]?.draft.subject).toBe('Atlas has 3 helpers waiting for you');
  });

  test('a helper whose question ended leaves the list at once; one left keeps its own task; none left closes it', async () => {
    const { made, standing } = setup(['maple', 'birch', 'oak']);
    const crew = [leadOf(), helper('maple'), helper('birch'), helper('oak')];
    await sweepAll(made, crew);
    standing.delete('oak');
    await sweepAll(made, crew);
    expect(made.asks.open()).toHaveLength(1);
    expect(made.asks.open()[0]?.draft.subject).toBe('Atlas has 2 helpers waiting for you');
    expect(made.asks.opened).toHaveLength(1);

    standing.delete('birch');
    await sweepAll(made, crew);
    expect(made.asks.open()).toHaveLength(1);
    expect(made.asks.open()[0]?.draft.subject).toBe('Maple is waiting for permission');

    standing.delete('maple');
    await sweepAll(made, crew);
    expect(made.asks.open()).toHaveLength(0);
  });

  test('each lead has its own task', async () => {
    const { made } = setup(['a1', 'a2', 'b1', 'b2']);
    await sweepAll(made, [
      leadOf('lead'),
      leadOf('other'),
      helper('a1'),
      helper('a2'),
      helper('b1', 'other'),
      helper('b2', 'other'),
    ]);
    expect(
      made.asks
        .open()
        .map(task => task.draft.key)
        .sort(),
    ).toEqual(['conversation.prompt:g:lead', 'conversation.prompt:g:other']);
  });

  test('a restart finds the open task of the lead and keeps it: no second buzz', async () => {
    const { made } = setup(['maple', 'birch']);
    const crew = [leadOf(), helper('maple'), helper('birch')];
    await sweepAll(made, crew);
    const restarted = made.make();
    for (const ferret of crew) restarted.changed(ferret.id);
    await restarted.sweep(crew);
    expect(made.asks.open()).toHaveLength(1);
    expect(made.asks.opened).toHaveLength(1);
  });

  test('a restart that finds one helper left closes the group task it forgot', async () => {
    const { made, standing } = setup(['maple', 'birch']);
    const crew = [leadOf(), helper('maple'), helper('birch')];
    await sweepAll(made, crew);
    standing.delete('birch');
    const restarted = made.make();
    for (const ferret of crew) restarted.changed(ferret.id);
    await restarted.sweep(crew);
    expect(made.asks.open()).toHaveLength(1);
    expect(made.asks.open()[0]?.draft.subject).toBe('Maple is waiting for permission');
  });

  test('a failing Asks is said once and asked again by the next sweep', async () => {
    let failing = true;
    const made = harness({ failRaise: () => failing });
    made.state.read = ferret =>
      ferret === 'maple' || ferret === 'birch' ? asked(`${ferret.padEnd(16, '0')}`.slice(0, 16)) : working;
    made.clock.ms = CLOCK_START + HELPER_HOLD_MS;
    const crew = [leadOf(), helper('maple'), helper('birch')];
    await sweepAll(made, crew);
    await sweepAll(made, crew);
    expect(made.said.filter(line => line.includes('helpers of lead'))).toHaveLength(1);
    failing = false;
    await sweepAll(made, crew);
    expect(made.asks.open()).toHaveLength(1);
  });
});

describe('a ferret parked on a screen nobody could read', () => {
  const unread: PromptRead = { turnState: 'needs-input', turnStateAt: LONG_AGO };

  test('is told like any other wait, in words that claim nothing, and the answer is in its terminal', async () => {
    const made = harness();
    made.state.read = () => unread;
    made.prompts.changed('f1');

    await made.prompts.sweep(idle('f1'));
    await made.prompts.sweep(idle('f1'));

    expect(made.asks.raises).toHaveLength(1);
    expect(made.asks.raises[0]).toMatchObject({
      subject: 'A ferret is waiting for your answer',
      context: 'Ferretry could not read this question.',
      howToResolve: 'Open its terminal and answer there. Then this closes by itself.',
    });
  });

  test('has no card of its own when its turn waits on a question of the structured kind (that question has the card)', async () => {
    const made = harness();
    made.questions.add('f1');
    made.state.read = () => unread;
    made.prompts.changed('f1');

    await made.prompts.sweep(idle('f1'));

    expect(made.asks.raises).toEqual([]);
  });

  test('is closed when the turn moves on', async () => {
    const made = harness();
    made.state.read = () => unread;
    made.prompts.changed('f1');
    await made.prompts.sweep(idle('f1'));
    made.state.read = () => working;
    await made.prompts.sweep(idle('f1'));

    expect(made.asks.open()).toHaveLength(0);
  });
});

describe('the way to answer, by the kind of wait', () => {
  test('a permission question and a dialog are answered in the chat, the pane own words only in the terminal', async () => {
    const made = harness();
    made.state.read = () => parked();
    made.prompts.changed('f1');
    await made.prompts.sweep(idle('f1'));
    expect(made.asks.raises[0]?.howToResolve).toBe('Open its chat and answer there. Then this closes by itself.');

    const words = harness();
    words.state.read = () => ({
      turnState: 'needs-input',
      turnStateAt: LONG_AGO,
      prompt: 'Press enter to continue',
    });
    words.prompts.changed('f1');
    await words.prompts.sweep(idle('f1'));
    expect(words.asks.raises[0]?.howToResolve).toBe('Open its terminal and answer there. Then this closes by itself.');
  });
});
