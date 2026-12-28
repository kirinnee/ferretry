/** Express installs the missing programs: the first question's line, the password page, the foot line, the working page's row, tmux first, one line for you. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  RouterProvider,
} from '@ferretry/app/testing';
import type { InstallJob, ToolsView } from '../../../contract/index.ts';
import { ToolsViewSchema } from '../../../contract/index.ts';
import { ExpressFlow } from '../../../app/features/express/express-flow.tsx';
import { footNote, installLine, planOf, stillInstalling, tmuxOf } from '../../../app/features/express/express-tools.ts';
import { helloMachine } from '../../fixtures/express-machine.ts';

ensureDom();

const PLACE = 'fy:onboarding:express:';
const READY = { at: 'ready', have: 'deepseek', tool: 'claude-code', login: 'deepseek', secret: 'DEEPSEEK_API_KEY' };
let view: Mounted | undefined;
let clock: ManualClock | null = null;
beforeEach(() => {
  sessionStorage.clear();
  clock = installManualClock();
});
afterEach(async () => {
  clock?.restore();
  clock = null;
  await view?.unmount();
  view = undefined;
});

/** Takes the page away (the tab's storage stays): a test may then draw it again. */
const dropView = async (): Promise<void> => {
  await view?.unmount();
  view = undefined;
};
const find = (selector: string): HTMLElement | null => view?.container.querySelector<HTMLElement>(selector) ?? null;
const text = (): string => view?.container.textContent ?? '';
/** The page's clock moves in steps of 100 ms, each in its own act, so a timer that a render starts is really started before the clock goes on. */
const wait = async (ms = 60): Promise<void> => {
  const turns = async (): Promise<void> => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  };
  await interact(turns);
  for (let left = ms; left > 0; left -= 100) {
    await interact(async () => {
      clock?.advance(Math.min(100, left));
      await turns();
    });
  }
};
const press = async (selector: string): Promise<void> => {
  await interact(() => {
    const target = find(selector);
    if (target === null) throw new Error(`nothing at ${selector}: ${text()}`);
    target.click();
  });
  await wait();
};
const pressLabel = async (label: string): Promise<void> => {
  await interact(() => {
    const button = [...(view?.container.querySelectorAll('button') ?? [])].find(
      item => item.textContent?.trim() === label,
    );
    if (button === undefined) throw new Error(`no button ${label}: ${text()}`);
    button.click();
  });
  await wait();
};
const field = (): HTMLInputElement | null => view?.container.querySelector('input[type="password"]') ?? null;
const typeInto = async (value: string): Promise<void> => {
  await interact(() => {
    const input = field();
    if (input === null) throw new Error('no field');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const row = (id: string, label: string, need: 'required' | 'recommended', state: 'missing' | 'present') => ({
  id,
  label,
  use: `what ${id} is for`,
  need,
  state,
  ...(state === 'present'
    ? {}
    : { get: { command: `one ${id} install ${id}`, from: [`${id} from apt`] }, hand: `sudo apt-get install -y ${id}` }),
});
const MISSING = [
  row('tmux', 'tmux', 'required', 'missing'),
  row('git', 'git', 'recommended', 'missing'),
  row('chrome', 'Google Chrome', 'recommended', 'missing'),
  row('x11', 'Sign-in window', 'recommended', 'missing'),
  row('fonts', 'Fonts', 'recommended', 'missing'),
];
const viewOf = (
  tools: readonly object[],
  more: { job?: InstallJob; password?: object; nix?: object } = {},
): ToolsView =>
  ToolsViewSchema.parse({
    platform: 'linux',
    manager: 'apt',
    handFirst: 'sudo apt-get update',
    tools,
    prelude: [],
    end: [],
    ...more,
  });
const PASSWORD = { computer: 'studio', user: 'anna' };
const job = (state: InstallJob['state'], tools: InstallJob['tools'], more: Partial<InstallJob> = {}): InstallJob => ({
  id: 'tools-1',
  state,
  tools,
  ...more,
});

type Call = ReturnType<typeof helloMachine>['client'];
interface Stand {
  view: ToolsView | undefined;
  presses: { tools: unknown; password: unknown }[];
  onPress?: (body: { tools: string[] }) => InstallJob;
  /** The press is not answered until this settles (the passkey question). */
  holdPress?: Promise<void>;
  /** The first read is not answered until this settles. */
  holdRead?: Promise<void>;
  /** A pause the machine keeps until this time (ms), then forgets (the job keeps saying "paused"). */
  pauseEnds?: number;
}
/** The made-up machine plus the programs routes: it behaves like the daemon, which keeps its LAST finished job until the next press. */
function machineWithTools(first: ToolsView | undefined) {
  const machine = helloMachine();
  const state: Stand = { view: first, presses: [] };
  const client: Call = {
    ...machine.client,
    call: (async (route: string, init: { params?: object; body?: unknown } = {}) => {
      if (route === 'GET /v1/onboarding/tools') {
        await state.holdRead;
        if (state.view === undefined) throw new Error('not served');
        if (state.pauseEnds === undefined || state.view.password === undefined) return state.view;
        const { pausedUntil: _gone, ...plain } = state.view.password;
        return {
          ...state.view,
          password:
            Date.now() < state.pauseEnds ? { ...plain, pausedUntil: new Date(state.pauseEnds).toISOString() } : plain,
        };
      }
      if (route === 'POST /v1/onboarding/tools/install') {
        const body = init.body as { tools: string[]; password?: string };
        state.presses.push({ tools: body.tools, password: body.password });
        await state.holdPress;
        const started =
          state.onPress?.(body) ??
          job(
            'running',
            body.tools.map(id => ({ id, state: 'waiting' }) as never),
            { id: `tools-${state.presses.length}` },
          );
        if (state.view !== undefined) state.view = { ...state.view, job: started };
        return started;
      }
      return machine.client.call(route as never, init as never);
    }) as unknown as Call['call'],
  };
  return { machine, client, state };
}

async function draw(client: Call, onAdvanced = () => {}): Promise<void> {
  view = await mount(
    <RouterProvider>
      <ExpressFlow
        client={{ ...client, subscribe: client.subscribe ?? (() => () => undefined) }}
        machine="Studio"
        onAdvanced={onAdvanced}
        onSkip={() => {}}
        onDone={() => {}}
      />
    </RouterProvider>,
  );
  await wait();
}

describe('the question page before the machine has answered', () => {
  it('shows a quiet "Looking at your computer…" with Back, never a blank page', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify({ at: 'ask' }));
    await draw({ call: () => new Promise<never>(() => {}), subscribe: () => () => undefined } as unknown as Call);
    expect(text()).toContain('Looking at your computer…');
    expect(find('[data-express-looking]')).not.toBeNull();
    expect(find('[data-step-back]')).not.toBeNull();
  });

  it('a read that fails says "Your computer did not answer" with Try again, not "Looking" for ever', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify({ at: 'ask' }));
    await draw({
      call: () => Promise.reject(new Error('no answer')),
      subscribe: () => () => undefined,
    } as unknown as Call);
    expect(text()).toContain('Your computer did not answer');
    expect(find('[data-express-try]')).not.toBeNull();
    expect(find('[data-step-back]')).not.toBeNull();
  });
});

describe('the first question says what Express installs (E1)', () => {
  it('names the really missing programs, the time and the password; the sign-in window and the fonts are left for the password page', async () => {
    const { client } = machineWithTools(viewOf(MISSING, { password: PASSWORD }));
    await draw(client);
    expect(find('[data-express-tools-line]')?.textContent).toBe(
      'Installs tmux, git and Chrome with apt. A few minutes, 1.5 GB, your computer’s password once.',
    );
  });

  it('no words about the password when sudo asks nothing; no Chrome, no size', async () => {
    const { client } = machineWithTools(
      viewOf([row('tmux', 'tmux', 'required', 'missing'), row('chrome', 'Google Chrome', 'recommended', 'present')]),
    );
    await draw(client);
    expect(find('[data-express-tools-line]')?.textContent).toBe('Installs tmux with apt. A minute or two.');
  });

  it('where sudo asks nothing the press is the consent: the card names ALL that is installed', async () => {
    const { client } = machineWithTools(viewOf(MISSING));
    await draw(client);
    expect(find('[data-express-tools-line]')?.textContent).toBe(
      'Installs tmux, git, Chrome, sign-in window and fonts with apt. A few minutes, 1.5 GB.',
    );
  });

  it('the way is the system’s own word: dnf, Homebrew; none for one that is neither', async () => {
    const withManager = (manager: 'dnf' | 'brew' | 'none') =>
      ToolsViewSchema.parse({ ...viewOf([row('tmux', 'tmux', 'required', 'missing')]), manager });
    const words = (manager: 'dnf' | 'brew' | 'none'): string | undefined => installLine(planOf(withManager(manager)));
    expect(words('dnf')).toBe('Installs tmux with dnf. A minute or two.');
    expect(words('brew')).toBe('Installs tmux with Homebrew. A minute or two.');
    expect(words('none')).toBe('Installs tmux. A minute or two.');
  });

  it('no line when nothing is missing, and none when the machine did not answer: Express goes on as it always did', async () => {
    const here = machineWithTools(viewOf([row('tmux', 'tmux', 'required', 'present')]));
    await draw(here.client);
    expect(find('[data-express-tools-line]')).toBeNull();
    await press('[data-express-go="express"]');
    expect(text()).toContain('What do you have?');
    await dropView();
    sessionStorage.clear();
    const silent = machineWithTools(undefined);
    await draw(silent.client);
    expect(find('[data-express-tools-line]')).toBeNull();
    await press('[data-express-go="express"]');
    expect(text()).toContain('What do you have?');
  });

  it('no password asked: the press installs at once, goes on, and the next pages say it in their foot line', async () => {
    const { client, state } = machineWithTools(viewOf(MISSING));
    state.onPress = body =>
      job(
        'running',
        body.tools.map(id => ({ id, state: id === 'tmux' ? 'installing' : 'waiting' }) as never),
      );
    await draw(client);
    await press('[data-express-go="express"]');
    expect(state.presses).toHaveLength(1);
    expect(text()).toContain('What do you have?');
    expect(find('[data-express-installing]')?.textContent).toBe('tmux, git and Chrome are installing. You can go on.');
  });

  it('a press that is refused comes back to the first question with the sentence', async () => {
    const { client, state } = machineWithTools(viewOf(MISSING));
    state.onPress = () => {
      throw new Error('A passkey is needed for this.');
    };
    await draw(client);
    await press('[data-express-go="express"]');
    expect(text()).toContain('Express or Advanced?');
    expect(find('[data-express-refused]')?.textContent).toBe('A passkey is needed for this.');
  });
});

describe('the computer’s password (E2)', () => {
  const asks = () => machineWithTools(viewOf(MISSING, { password: PASSWORD }));

  it('comes right after the press, names the computer and every program, and goes on only after sudo said yes', async () => {
    const { client, state } = asks();
    state.onPress = body =>
      job(
        'running',
        body.tools.map(id => ({ id, state: 'waiting' }) as never),
      );
    await draw(client);
    await press('[data-express-go="express"]');
    expect(text()).toContain('Your computer’s password');
    expect(text()).toContain('To install on studio: tmux, git, Google Chrome, sign-in window, fonts.');
    expect(find('label[for="tools-password-field"]')?.textContent).toBe('Password of anna');
    expect(text()).toContain('Goes to sudo once. Not kept.');
    await typeInto('MARKER-pw');
    await pressLabel('Install');
    expect(state.presses).toEqual([{ tools: ['tmux', 'git', 'chrome', 'x11', 'fonts'], password: 'MARKER-pw' }]);
    expect(field()?.value ?? '').toBe('');
    // sudo has not answered yet: the page stays (the button works)
    expect(text()).toContain('Your computer’s password');
    // sudo says yes: a tool installs
    state.view = viewOf(MISSING, {
      password: PASSWORD,
      job: job('running', [
        { id: 'tmux', state: 'installing' },
        { id: 'git', state: 'waiting' },
      ]),
    });
    await wait(1_100);
    expect(text()).toContain('What do you have?');
    expect(find('[data-express-installing]')?.textContent).toBe('tmux and git are installing. You can go on.');
  });

  it('a wrong password is said at the field, with the tries left, and the page stays', async () => {
    const { client, state } = asks();
    state.onPress = body =>
      job(
        'finished',
        body.tools.map(
          id => ({ id, state: 'failed', why: 'That password was not accepted. Nothing was changed.' }) as never,
        ),
        { refused: 'wrong-password', triesLeft: 2 },
      );
    await draw(client);
    await press('[data-express-go="express"]');
    await typeInto('nope');
    await pressLabel('Install');
    expect(text()).toContain('Your computer’s password');
    expect(find('[data-tools-wrong-password]')?.textContent).toContain('2 tries left');
    expect(field()?.value ?? '').toBe('');
  });

  it('"Go on without it": straight on, nothing installed', async () => {
    const { client, state } = asks();
    await draw(client);
    await press('[data-express-go="express"]');
    await pressLabel('Go on without it');
    expect(state.presses).toEqual([]);
    expect(text()).toContain('What do you have?');
  });

  it('the five ways to empty the field hold here too: the press, Back, two minutes, the background, leaving the step', async () => {
    const { client, state } = asks();
    state.onPress = body =>
      job(
        'running',
        body.tools.map(id => ({ id, state: 'waiting' }) as never),
      );
    await draw(client);
    // 1. the press
    await press('[data-express-go="express"]');
    await typeInto('MARKER-1');
    await pressLabel('Install');
    expect(field()?.value ?? '').toBe('');
    // 2. Back (the press went out and the page is still waiting: leave it with a fresh start)
    sessionStorage.clear();
    await dropView();
    state.view = viewOf(MISSING, { password: PASSWORD });
    await draw(client);
    await press('[data-express-go="express"]');
    await typeInto('MARKER-2');
    await press('[data-step-back]');
    expect(text()).toContain('Express or Advanced?');
    // 3. two minutes
    await press('[data-express-go="express"]');
    await typeInto('MARKER-3');
    await wait(125_000);
    expect(field()).toBeNull();
    expect(text()).toContain('Ended after two minutes without an answer.');
    // 4. the background
    await pressLabel('Try again');
    await typeInto('MARKER-4');
    await interact(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(field()?.value).toBe('');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    // 5. leaving the step
    await typeInto('MARKER-5');
    const input = field();
    await dropView();
    expect(input?.value).toBe('');
  });
});

describe('the working page (E4) and one line for you (E6)', () => {
  it('waits for tmux only: the row says "Installing tmux and git", the first ferret is asked after tmux is here, and Chrome goes on behind', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    sessionStorage.setItem(`${PLACE}:tools`, 'pressed');
    const { client, state, machine } = machineWithTools(
      viewOf(MISSING, {
        job: job('running', [
          { id: 'tmux', state: 'installing' },
          { id: 'git', state: 'waiting' },
          { id: 'chrome', state: 'waiting' },
        ]),
      }),
    );
    await draw(client);
    await wait(500);
    expect(find('[data-express-tasks]')?.textContent).toContain('Installing tmux and git');
    expect(machine.starts).toHaveLength(0);
    // tmux is here; Chrome still installs behind
    state.view = viewOf([row('tmux', 'tmux', 'required', 'present'), ...MISSING.slice(1)], {
      job: job('running', [
        { id: 'tmux', state: 'here' },
        { id: 'git', state: 'here' },
        { id: 'chrome', state: 'installing' },
      ]),
    });
    await wait(5_000);
    expect(machine.starts).toHaveLength(1);
    expect(find('[data-express-answer]')).not.toBeNull();
    expect(text()).toContain('Google Chrome is still installing.');
  });

  it('a tool other than tmux that did not install is one quiet line on the end page, never a stop', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    const { client } = machineWithTools(
      viewOf([row('tmux', 'tmux', 'required', 'present'), row('chrome', 'Google Chrome', 'recommended', 'missing')], {
        job: job('finished', [
          { id: 'tmux', state: 'here' },
          { id: 'chrome', state: 'failed', why: 'It did not install.' },
        ]),
      }),
    );
    await draw(client);
    await wait(5_000);
    expect(find('[data-express-answer]')).not.toBeNull();
    expect(text()).toContain('Google Chrome did not install. Settings, Computer tools has the way to try again.');
  });

  it('tmux is missing and nothing brings it (went on without the password): "One line for you" BEFORE any ferret is asked, and Check again goes on when tmux is here', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    sessionStorage.setItem(`${PLACE}:tools`, 'declined');
    const { client, state, machine } = machineWithTools(viewOf(MISSING, { password: PASSWORD }));
    await draw(client);
    await wait(500);
    expect(text()).toContain('One line for you');
    expect(text()).toContain('No ferret can start without tmux. Run this in a terminal on studio:');
    expect(text()).toContain('sudo apt-get update ; sudo apt-get install -y tmux');
    expect(machine.starts).toHaveLength(0);
    state.view = viewOf([row('tmux', 'tmux', 'required', 'present')], { password: PASSWORD });
    await press('[data-express-check]');
    await wait(5_000);
    expect(machine.starts).toHaveLength(1);
    expect(find('[data-express-answer]')).not.toBeNull();
  });

  it('the daemon was restarted in the middle (a press went out, there is no job now, tmux is missing): the password page again, with the "restarted" sentence', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    sessionStorage.setItem(`${PLACE}:tools`, 'pressed');
    const { client } = machineWithTools(viewOf(MISSING, { password: PASSWORD }));
    await draw(client);
    await wait(500);
    expect(text()).toContain('Your computer’s password');
    expect(find('[data-express-restarted]')?.textContent).toContain('Ferretry was restarted while it installed.');
  });

  it('Express with nothing missing behaves as it always did: no row, no note, and no call of its own for the programs after the first read', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    const { client, state, machine } = machineWithTools(viewOf([row('tmux', 'tmux', 'required', 'present')]));
    await draw(client);
    await wait(5_000);
    expect(find('[data-express-tasks]')?.textContent ?? '').not.toContain('Installing');
    expect(state.presses).toEqual([]);
    expect(machine.starts).toHaveLength(1);
  });
});

const gateOf = (): { open: Promise<void>; release: () => void } => {
  let release = (): void => {};
  const open = new Promise<void>(resolve => {
    release = resolve;
  });
  return { open, release };
};
const installingJob = (id: string): InstallJob =>
  job(
    'running',
    [
      { id: 'tmux', state: 'installing' },
      { id: 'git', state: 'waiting' },
    ],
    { id },
  );

describe('the machine keeps its LAST job until the next press (what the daemon does)', () => {
  const asks = () => machineWithTools(viewOf(MISSING, { password: PASSWORD }));

  it('a wrong password, then the right one: the old refused job is not sudo’s answer to the second press', async () => {
    const { client, state } = asks();
    state.onPress = () =>
      state.presses.length === 1
        ? job(
            'finished',
            MISSING.map(item => ({ id: item.id, state: 'failed' }) as never),
            {
              id: 'tools-1',
              refused: 'wrong-password',
              triesLeft: 2,
            },
          )
        : installingJob('tools-2');
    await draw(client);
    await press('[data-express-go="express"]');
    await typeInto('wrong');
    await pressLabel('Install');
    expect(find('[data-tools-wrong-password]')?.textContent).toContain('2 tries left');
    // the second press waits at the passkey question: the old refused job must not end the wait, nor the ten seconds start
    const hold = gateOf();
    state.holdPress = hold.open;
    await typeInto('right');
    await pressLabel('Install');
    await wait(12_000);
    expect(state.presses).toHaveLength(2);
    expect(text()).toContain('Your computer’s password');
    hold.release();
    await wait(1_500);
    expect(text()).toContain('What do you have?');
    expect(find('[data-express-installing]')?.textContent).toBe('tmux and git are installing. You can go on.');
  });

  it('after a wrong password the cursor is in the field again (the field stayed drawn while sudo was asked)', async () => {
    const { client, state } = asks();
    state.onPress = () =>
      job(
        'finished',
        MISSING.map(item => ({ id: item.id, state: 'failed' }) as never),
        {
          id: 'tools-1',
          refused: 'wrong-password',
          triesLeft: 2,
        },
      );
    await draw(client);
    await press('[data-express-go="express"]');
    await typeInto('wrong');
    await pressLabel('Install');
    expect(find('[data-tools-wrong-password]')).not.toBeNull();
    expect(field()).not.toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it('any older finished job is not an answer either, and the ten seconds start when the press is accepted', async () => {
    const { client, state } = machineWithTools(
      viewOf(MISSING, { password: PASSWORD, job: job('finished', [{ id: 'git', state: 'here' }], { id: 'tools-0' }) }),
    );
    await draw(client);
    await press('[data-express-go="express"]');
    const hold = gateOf();
    state.holdPress = hold.open;
    await typeInto('right');
    await pressLabel('Install');
    await wait(12_000);
    expect(text()).toContain('Your computer’s password');
    hold.release();
    await wait(5_000);
    // sudo has not said anything yet: still waiting
    expect(text()).toContain('Your computer’s password');
    await wait(6_000);
    expect(text()).toContain('What do you have?');
  });

  it('after a pause the field comes back: once the machine says the pause is over the old "paused" job no longer counts', async () => {
    const { client, state } = asks();
    state.onPress = () => {
      state.pauseEnds = Date.now() + 20_000;
      return job(
        'finished',
        MISSING.map(item => ({ id: item.id, state: 'failed' }) as never),
        {
          id: 'tools-1',
          refused: 'paused',
        },
      );
    };
    await draw(client);
    await press('[data-express-go="express"]');
    await typeInto('wrong');
    await pressLabel('Install');
    await wait(1_000);
    expect(find('[data-tools-paused]')).not.toBeNull();
    expect(field()).toBeNull();
    await wait(25_000);
    expect(find('[data-tools-paused]')).toBeNull();
    expect(field()).not.toBeNull();
    // and a new press goes out
    state.onPress = () => installingJob('tools-2');
    await typeInto('right');
    await pressLabel('Install');
    await wait(1_500);
    expect(state.presses).toHaveLength(2);
    expect(text()).toContain('What do you have?');
  });

  it('from the working page back to the password and on again: the place keeps the company, the login and the key', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    const { client, state, machine } = asks();
    state.onPress = () => installingJob('tools-1');
    await draw(client);
    await wait(500);
    // nothing chosen in this tab, a password would do: the password page, not the line
    expect(text()).toContain('Your computer’s password');
    expect(find('[data-express-line]')).toBeNull();
    expect(find('[data-express-restarted]')).toBeNull();
    await typeInto('right');
    await pressLabel('Install');
    await wait(1_500);
    expect(text()).not.toContain('What do you have?');
    expect(find('[data-express-tasks]')).not.toBeNull();
    expect(machine.starts).toHaveLength(0);
    expect(JSON.parse(sessionStorage.getItem(PLACE) ?? '{}')).toEqual(READY);
  });
});

describe('the card, the press and the line', () => {
  it('a press before the first read answered waits for it (at most three seconds) and installs nothing the card did not name', async () => {
    const { client, state } = machineWithTools(viewOf(MISSING));
    const hold = gateOf();
    state.holdRead = hold.open;
    await draw(client);
    await press('[data-express-go="express"]');
    expect(find('[data-express-tools-line]')?.textContent).toBe('Looking at this computer…');
    expect(text()).toContain('Express or Advanced?');
    hold.release();
    await wait(200);
    // the card now says what it would install; nothing was installed by the first press
    expect(find('[data-express-tools-line]')?.textContent).toContain('Installs tmux, git, Chrome');
    expect(state.presses).toEqual([]);
    expect(text()).toContain('Express or Advanced?');
  });

  it('a machine that never answers the read: after three seconds Express goes on, as it always did', async () => {
    const { client, state } = machineWithTools(viewOf(MISSING));
    state.holdRead = gateOf().open;
    await draw(client);
    await press('[data-express-go="express"]');
    await wait(3_500);
    expect(text()).toContain('What do you have?');
    expect(state.presses).toEqual([]);
  });

  it('a double press on Express sends one request', async () => {
    const { client, state } = machineWithTools(viewOf(MISSING));
    const hold = gateOf();
    state.holdPress = hold.open;
    await draw(client);
    await press('[data-express-go="express"]');
    await press('[data-express-go="express"]');
    expect(state.presses).toHaveLength(1);
    hold.release();
    await wait(200);
    expect(state.presses).toHaveLength(1);
  });

  it('One line for you with no line to run (no known package manager): the tools page’s own words, never "Run this" over nothing', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    sessionStorage.setItem(`${PLACE}:tools`, 'declined');
    const { client } = machineWithTools(
      ToolsViewSchema.parse({
        platform: 'other',
        manager: 'none',
        tools: [
          {
            id: 'tmux',
            label: 'tmux',
            use: 'keeps your ferrets running',
            need: 'required',
            state: 'missing',
            get: { byHand: 'Install tmux with your system’s package manager.' },
          },
        ],
        prelude: [],
        end: [],
      }),
    );
    await draw(client);
    await wait(500);
    expect(text()).toContain('One line for you');
    expect(text()).toContain('No ferret can start without tmux. Install tmux with your system’s package manager.');
    expect(text()).not.toContain('Run this in a terminal');
  });
});

describe('the words that name what installs', () => {
  const only = (id: string) =>
    viewOf(MISSING, { job: job('running', [{ id, state: 'installing' }] as InstallJob['tools']) });
  it('"Fonts" is a plural name: "fonts are installing", "Fonts are still installing"; one program is "is"', () => {
    expect(footNote(only('fonts'))).toBe('fonts are installing. You can go on.');
    expect(stillInstalling(only('fonts'))).toBe('Fonts are still installing.');
    expect(footNote(only('git'))).toBe('git is installing. You can go on.');
    expect(stillInstalling(only('chrome'))).toBe('Google Chrome is still installing.');
  });
});

describe('where tmux stands', () => {
  it('a job that says tmux is here counts as here even when the row is still old', () => {
    const old = viewOf([row('tmux', 'tmux', 'required', 'missing')], {
      job: job('running', [{ id: 'tmux', state: 'here' }]),
    });
    expect(tmuxOf(old)).toBe('here');
  });
});

describe('the password page opened from the working page (the place "ask" with "from")', () => {
  const opened = () => {
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    return machineWithTools(viewOf(MISSING, { password: PASSWORD }));
  };

  it('a refused press (the passkey was not given) stays on the page, with the sentence, and keeps the company, the login and the key', async () => {
    const { client, state, machine } = opened();
    machine.logins.add('deepseek');
    machine.secrets.add('DEEPSEEK_API_KEY');
    state.onPress = () => {
      throw new Error('A passkey is needed for this.');
    };
    await draw(client);
    await wait(500);
    expect(text()).toContain('Your computer’s password');
    await typeInto('right');
    await pressLabel('Install');
    await wait(300);
    expect(text()).toContain('Your computer’s password');
    expect(find('[data-express-refused]')?.textContent).toBe('A passkey is needed for this.');
    expect(JSON.parse(sessionStorage.getItem(PLACE) ?? '{}')).toMatchObject({ at: 'ask', from: READY });
    expect(machine.logins.has('deepseek')).toBe(true);
    expect(machine.secrets.has('DEEPSEEK_API_KEY')).toBe(true);
    // a new press clears the sentence
    state.onPress = () => installingJob('tools-2');
    await typeInto('right');
    await pressLabel('Install');
    expect(find('[data-express-refused]')).toBeNull();
  });

  it('Back goes to "What do you have?" and leaves nothing of the try behind: its login and key are taken away, so no second login is made', async () => {
    const { client, machine } = opened();
    machine.logins.add('deepseek');
    machine.secrets.add('DEEPSEEK_API_KEY');
    await draw(client);
    await wait(500);
    expect(text()).toContain('Your computer’s password');
    await press('[data-step-back]');
    await wait(500);
    expect(text()).toContain('What do you have?');
    expect(machine.logins.has('deepseek')).toBe(false);
    expect(machine.secrets.has('DEEPSEEK_API_KEY')).toBe(false);
  });
});

describe('Nix is its own first step (E0)', () => {
  const folder = { nix: '/nix', programs: '/home/anna/.local/share/ferretry/nix/0954f7ee2f6b/profile' };
  const look = (more: object = {}) => ({
    there: false,
    ours: false,
    fits: true,
    prelude: ['a line as root'],
    end: [],
    install: { version: '2.36.1', sizeMb: 400 },
    way: 'nix',
    folder,
    ...more,
  });
  const nixRow = (id: string, label: string, state: 'missing' | 'present', root = true) => ({
    ...row(id, label, 'recommended', state),
    ...(state === 'missing'
      ? { nixGet: { command: `one ${id} nix`, from: [`${id} from Nix`], root }, from: { nix: 'nix', system: 'apt' } }
      : {}),
  });
  const ROWS = [
    nixRow('tmux', 'tmux', 'missing'),
    nixRow('git', 'git', 'missing'),
    nixRow('chrome', 'Google Chrome', 'missing'),
  ];
  const here = (more: object = {}) => viewOf(ROWS, { password: PASSWORD, nix: look(), ...more });

  it('the press goes to a page of its own: what Nix is, where it goes, what it asks and what comes after; nothing is sent yet', async () => {
    const { client, state } = machineWithTools(here());
    await draw(client);
    await press('[data-express-go="express"]');
    expect(text()).toContain('Ferretry needs Nix');
    expect(text()).toContain('Nix installs programs without touching the ones you have.');
    const facts = find('[data-express-nix-facts]')?.textContent ?? '';
    expect(facts).toContain('/nix, for the whole computer');
    expect(facts).toContain('About 400 MB with the programs');
    expect(facts).toContain(folder.programs);
    expect(facts).toContain('Your computer’s password, once');
    expect(find('[data-express-nix-then]')?.textContent).toBe('Then it installs tmux, git and Chrome.');
    expect(find('[data-express-nix-skip]')?.textContent).toBe(
      'If you skip this, tmux stays missing and no ferret can start.',
    );
    expect(field()).not.toBeNull();
    expect([...(view?.container.querySelectorAll('button') ?? [])].map(item => item.textContent?.trim())).toContain(
      'Install Nix',
    );
    expect(text()).toContain('Skip for now');
    expect(state.presses).toEqual([]);
  });

  it('Install Nix is ONE press with every program and the password: nothing is pressed again when Nix is in, so one passkey and one sudo', async () => {
    const { client, state } = machineWithTools(here());
    state.onPress = () =>
      job(
        'running',
        [
          { id: 'tmux', state: 'waiting' },
          { id: 'git', state: 'waiting' },
          { id: 'chrome', state: 'waiting' },
        ],
        { nix: { state: 'installing' } },
      );
    await draw(client);
    await press('[data-express-go="express"]');
    await typeInto('MARKER-pw');
    await pressLabel('Install Nix');
    expect(state.presses).toEqual([{ tools: ['tmux', 'git', 'chrome'], password: 'MARKER-pw' }]);
    expect(field()?.value ?? '').toBe('');
    // sudo said yes: Nix is installing; the page goes on and says so at the foot
    await wait(1_100);
    expect(text()).toContain('What do you have?');
    expect(find('[data-express-installing]')?.textContent).toBe('Nix is installing. You can go on.');
    // the daemon did Nix and then the programs: the job is over, everything is here, and the page asked for nothing more
    state.view = viewOf(
      [
        nixRow('tmux', 'tmux', 'present'),
        nixRow('git', 'git', 'present'),
        nixRow('chrome', 'Google Chrome', 'present'),
      ],
      {
        password: PASSWORD,
        nix: look({ there: true, prelude: [] }),
        job: job(
          'finished',
          [
            { id: 'tmux', state: 'here' },
            { id: 'git', state: 'here' },
            { id: 'chrome', state: 'here' },
          ],
          { nix: { state: 'ready' } },
        ),
      },
    );
    await wait(3_000);
    expect(state.presses).toHaveLength(1);
  });

  it('the daemon was restarted in the middle of Nix (no job any more, tmux missing): the password page again with the "restarted" sentence, never a wait for ever', async () => {
    const { client, state } = machineWithTools(here());
    await draw(client);
    await press('[data-express-go="express"]');
    await typeInto('MARKER-pw');
    await pressLabel('Install Nix');
    expect(state.presses).toHaveLength(1);
    // the machine lost the job; the tab goes on to the working page
    await dropView();
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    state.view = here();
    await draw(client);
    await wait(5_000);
    expect(text()).toContain('Your computer’s password');
    expect(find('[data-express-restarted]')?.textContent).toContain('Ferretry was restarted while it installed.');
  });

  it('no password asked: the page has no field and no "Asks" fact, and the press is still its own, never silent', async () => {
    const { client, state } = machineWithTools(
      viewOf([nixRow('tmux', 'tmux', 'missing'), nixRow('git', 'git', 'missing')], {
        nix: look({ prelude: ['a line as root'] }),
      }),
    );
    await draw(client);
    await press('[data-express-go="express"]');
    expect(text()).toContain('Ferretry needs Nix');
    expect(field()).toBeNull();
    expect(find('[data-express-nix-facts]')?.textContent).not.toContain('password');
    expect(state.presses).toEqual([]);
    await pressLabel('Install Nix');
    expect(state.presses).toEqual([{ tools: ['tmux', 'git'], password: undefined }]);
  });

  it('where Nix is there already there is no Nix page: the press is as it always was', async () => {
    const { client, state } = machineWithTools(
      viewOf([nixRow('tmux', 'tmux', 'missing', false)], { nix: look({ there: true, prelude: [] }) }),
    );
    await draw(client);
    await press('[data-express-go="express"]');
    expect(text()).not.toContain('Ferretry needs Nix');
    expect(state.presses).toEqual([{ tools: ['tmux'], password: undefined }]);
  });

  describe('the daemon ended in the middle (point 27): Express says it, and where Nix is there it offers the press', () => {
    /** Nix is in, tmux and git are not, no job: the shape the machine is left in when it ended during the Nix install. */
    const ended = () =>
      viewOf([nixRow('tmux', 'tmux', 'missing', false), nixRow('git', 'git', 'missing', false)], {
        password: PASSWORD,
        nix: look({ there: true, prelude: [] }),
      });

    it('on the working page: the sentence and the PRESS (no password), never "One line for you"', async () => {
      sessionStorage.setItem(PLACE, JSON.stringify(READY));
      sessionStorage.setItem(`${PLACE}:tools`, 'pressed');
      const { client, state } = machineWithTools(ended());
      await draw(client);
      await wait(1_000);
      expect(text()).not.toContain('One line for you');
      expect(find('[data-express-restarted]')?.textContent).toContain('Ferretry was restarted while it installed.');
      expect(field()).toBeNull();
      expect(state.presses).toEqual([]);
      await pressLabel('Install');
      expect(state.presses).toEqual([{ tools: ['tmux', 'git'], password: undefined }]);
    });

    it('a person who went on to "What do you have?" sees the sentence there too, names what is missing, and one press brings it', async () => {
      sessionStorage.setItem(PLACE, JSON.stringify({ at: 'have' }));
      sessionStorage.setItem(`${PLACE}:tools`, 'pressed');
      const { client, state } = machineWithTools(ended());
      await draw(client);
      await wait(500);
      expect(text()).toContain('What do you have?');
      const said = find('[data-express-restarted]')?.textContent ?? '';
      // the program cannot know the install was cut, so it does not say the daemon was restarted
      expect(said).toBe('tmux and git are still missing.');
      expect(state.presses).toEqual([]);
      await pressLabel('Install tmux and git');
      expect(text()).toContain('Install what is missing');
      await pressLabel('Install');
      expect(state.presses).toEqual([{ tools: ['tmux', 'git'], password: undefined }]);
    });

    it('says nothing on the key page: the button would take the person away from a key being typed', async () => {
      sessionStorage.setItem(PLACE, JSON.stringify({ at: 'key', have: 'deepseek', tool: 'claude-code' }));
      sessionStorage.setItem(`${PLACE}:tools`, 'pressed');
      const { client } = machineWithTools(ended());
      await draw(client);
      await wait(500);
      expect(find('[data-express-restarted]')).toBeNull();
      expect(find('[data-express-restarted-press]')).toBeNull();
    });

    it('says nothing when no press went out, or while a job runs, or when the person went on without', async () => {
      for (const chosen of [undefined, 'declined'] as const) {
        sessionStorage.clear();
        sessionStorage.setItem(PLACE, JSON.stringify({ at: 'have' }));
        if (chosen !== undefined) sessionStorage.setItem(`${PLACE}:tools`, chosen);
        const { client } = machineWithTools(ended());
        await draw(client);
        await wait(500);
        expect(find('[data-express-restarted]')).toBeNull();
        await dropView();
      }
      sessionStorage.clear();
      sessionStorage.setItem(PLACE, JSON.stringify({ at: 'have' }));
      sessionStorage.setItem(`${PLACE}:tools`, 'pressed');
      const running = machineWithTools(
        viewOf([nixRow('tmux', 'tmux', 'missing', false)], {
          nix: look({ there: true, prelude: [] }),
          job: job('running', [{ id: 'tmux', state: 'installing' }]),
        }),
      );
      await draw(running.client);
      await wait(500);
      expect(find('[data-express-restarted]')).toBeNull();
    });
  });

  it('"Skip for now" goes on without installing anything', async () => {
    const { client, state } = machineWithTools(here());
    await draw(client);
    await press('[data-express-go="express"]');
    await pressLabel('Skip for now');
    expect(state.presses).toEqual([]);
    expect(text()).toContain('What do you have?');
  });
});
