/**
 * The Agents tab on the REAL host view (`machineSettingsView`): a client that can send "limits.yaml changed" frames, a
 * machine read that can be held open or made to fail, and a file read that can be held open. Written from rosemary's
 * round-2 probe: two frames close together, answers out of order, a frame of the page's own save, a flip while a save runs.
 */
import { afterEach, expect, it } from 'bun:test';
import { AgentsTab } from '../../../../../../app/features/fleet/machine/agents-tab.tsx';
import { machineSettingsView } from '../../../../../../app/views/machine-settings-host.tsx';
import { interact, type Mounted, mount as mountView, must } from '../../../../support/dom.ts';
import { machine, READS, scripted } from '../account-support.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});
const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};
const BASE = { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: false };
const gate = () => {
  let go!: () => void;
  const promise = new Promise<void>(resolve => {
    go = resolve;
  });
  return { promise, go };
};

interface World {
  effect: typeof BASE;
  text: string;
  state: string;
  etag?: string;
  machineWait?: () => Promise<unknown> | undefined;
  machineFail?: boolean;
  fileWait?: () => Promise<unknown> | undefined;
  save?: (body: unknown) => unknown;
}

async function open(world: World) {
  const listeners = new Map<string, Set<(frame: unknown) => void>>();
  const base = scripted({
    ...READS(),
    'GET /v1/runtimes/machine': async () => {
      const effect = world.effect;
      await world.machineWait?.();
      if (world.machineFail === true) throw new Error('gone');
      return machine({ agentControl: effect });
    },
    'GET /v1/config/file': async (call: { query: Record<string, string> }) => {
      if (call.query['path'] !== 'limits.yaml') return { path: call.query['path'], exists: false, text: '', etag: 'x' };
      const answer = {
        path: 'limits.yaml',
        exists: true,
        text: world.text,
        etag: world.etag ?? 'e',
        state: world.state,
      };
      await world.fileWait?.();
      return answer;
    },
    'PATCH /v1/ferrets/agent-control': (call: { body: unknown }) => world.save?.(call.body),
  });
  const client = {
    ...base,
    subscribe: (event: { name: string }, listener: (frame: unknown) => void) => {
      const set = listeners.get(event.name) ?? new Set();
      listeners.set(event.name, set);
      set.add(listener);
      return () => set.delete(listener);
    },
  };
  const View = machineSettingsView(client as never, AgentsTab) as unknown as () => React.JSX.Element;
  const view = await mountView(<View />);
  mounted.push(view);
  await settle();
  const raw = (): void => {
    for (const listener of [...(listeners.get('kernel.config-changed') ?? [])])
      listener({ plugin: 'ferrets', path: 'limits.yaml', state: 'valid', etag: 'e2' });
  };
  const frame = async (): Promise<void> => {
    await interact(raw);
    await settle();
  };
  const row = (name: string) => {
    const element = view.container.querySelector<HTMLElement>(`[data-setting-row="${name}"]`);
    if (element === null) return null;
    const control = must(element.querySelector<HTMLElement>('[role="switch"]'), 'switch');
    return {
      on: control.getAttribute('aria-checked'),
      disabled: control.hasAttribute('disabled') || control.getAttribute('aria-disabled') === 'true',
      text: element.textContent ?? '',
      keep: element.querySelector('[data-agent-control-keep-off]') !== null,
    };
  };
  const click = async (selector: string): Promise<void> => {
    const element = must(view.container.querySelector<HTMLElement>(selector), selector);
    await interact(() => element.click());
    await settle();
  };
  const text = (selector: string): string | null => view.container.querySelector(selector)?.textContent ?? null;
  return { view, frame, raw, row, click, text };
}
const flip = (name: string): string => `[data-setting-row="${name}"] [role="switch"]`;
const answer = (world: World, over: Record<string, unknown> = {}) => ({
  outcome: 'applied',
  etag: 'e',
  agentControl: world.effect,
  waiting: [],
  replaced: [],
  problem: false,
  ...over,
});

it('N2) two frames while the machine read is in flight: the tab stays and the unsaved edits survive, before and after the answer', async () => {
  const world: World = { effect: BASE, text: '', state: 'ok' };
  const page = await open(world);
  await page.click(flip('Terminals'));
  await page.click(flip('Agenda mode for new ferrets'));
  const held = gate();
  world.machineWait = () => held.promise;
  await page.frame();
  await page.frame();
  expect(page.row('Terminals')?.on, 'the tab is still there, with the edit').toBe('false');
  held.go();
  await settle();
  expect(page.row('Terminals')?.on).toBe('false');
  expect(page.row('Agenda mode for new ferrets')?.on).toBe('false');
});

it('N2) a background read that FAILS keeps the last view and the edits, with the error above it', async () => {
  const world: World = { effect: BASE, text: '', state: 'ok' };
  const page = await open(world);
  await page.click(flip('Terminals'));
  world.machineFail = true;
  await page.frame();
  expect(page.row('Terminals')?.on).toBe('false');
  expect(page.view.container.querySelector('[data-machine-unreadable]')).not.toBeNull();
});

it('b) a save of two switches whose second is refused: the failure stays when the late frames of the first call come', async () => {
  const world: World = { effect: BASE, text: '', state: 'ok' };
  let calls = 0;
  const page = await open(world);
  world.save = () => {
    calls += 1;
    if (calls === 2) throw new Error('second refused');
    world.effect = { ...BASE, terminals: false };
    world.text = 'agentControl:\n  terminals: false\n';
    return answer(world);
  };
  await page.click(flip('Terminals'));
  await page.click(flip('Page scripts'));
  await page.click('[data-change-submit]');
  expect(page.text('[data-agent-control-not-saved]')).toContain('second refused');
  await page.frame();
  expect(page.text('[data-agent-control-not-saved]'), 'the page’s own frame does not wipe it').toContain(
    'second refused',
  );
  expect(page.row('Page scripts')?.on).toBe('true');
});

it('b) the note "a change is still waiting" stays when the page’s own frame comes after its save, and goes when the file really moved', async () => {
  const world: World = { effect: BASE, text: 'agentControl:\n  ferretrySettings: true\n', state: 'pending' };
  const page = await open(world);
  world.save = () => {
    world.effect = { ...BASE, browsers: false };
    world.text += '  browsers: false\n';
    return answer(world, { waiting: ['agents may now control Ferretry settings'] });
  };
  await page.click(flip('Browsers'));
  await page.click('[data-change-submit]');
  expect(page.text('[data-agent-control-note]')).toContain('agents may now control Ferretry settings');
  await page.frame();
  expect(page.text('[data-agent-control-note]')).toContain('agents may now control Ferretry settings');
  // Somebody confirms elsewhere: the file's state moved, so the note goes.
  world.state = 'ok';
  world.effect = { ...world.effect, ferretrySettings: true };
  await page.frame();
  expect(page.view.container.querySelector('[data-agent-control-note]')).toBeNull();
});

it('a) file answers out of order: the newest read counts (held, then discarded, and the older answer comes last)', async () => {
  const world: World = { effect: BASE, text: '', state: 'ok' };
  const page = await open(world);
  const held = gate();
  world.text = 'agentControl:\n  ferretrySettings: true\n';
  world.state = 'pending';
  world.fileWait = () => held.promise;
  await page.frame();
  world.text = '';
  world.state = 'ok';
  world.fileWait = undefined;
  await page.frame();
  held.go();
  await settle();
  expect(page.row('Ferretry settings')?.keep).toBe(false);
  expect(page.row('Ferretry settings')?.text).not.toContain('Waiting for you');
});

it('c) the switches are disabled while a save runs, and a flip cannot be lost', async () => {
  const world: World = { effect: BASE, text: '', state: 'ok' };
  const page = await open(world);
  const held = gate();
  world.save = async () => {
    await held.promise;
    world.effect = { ...BASE, terminals: false };
    return answer(world);
  };
  await page.click(flip('Terminals'));
  await page.click('[data-change-submit]');
  expect(page.row('Browsers')?.disabled).toBe(true);
  held.go();
  await settle();
  expect(page.row('Browsers')?.disabled).toBe(false);
});

it('machine answer before or after the file’s: right in the end, and no false "waiting" row in between', async () => {
  for (const late of ['machineWait', 'fileWait'] as const) {
    const world: World = { effect: BASE, text: 'agentControl:\n  ferretrySettings: true\n', state: 'pending' };
    const page = await open(world);
    const held = gate();
    world[late] = () => held.promise;
    world.effect = { ...BASE, ferretrySettings: true };
    world.state = 'ok';
    await page.frame();
    held.go();
    await settle();
    expect(page.row('Ferretry settings')).toMatchObject({ on: 'true', keep: false });
  }
});

it('"X was not saved: reason" stays when the file is read again after a 409; it goes when a save starts or THAT switch is flipped', async () => {
  const world: World = { effect: BASE, text: '', state: 'ok' };
  let calls = 0;
  const page = await open(world);
  world.save = () => {
    calls += 1;
    if (calls === 2) throw new Error('limits.yaml changed since it was read; read it again and redo the change');
    world.effect = { ...BASE, terminals: false };
    world.text = 'agentControl:\n  terminals: false\n';
    return answer(world);
  };
  await page.click(flip('Terminals'));
  await page.click(flip('Page scripts'));
  await page.click('[data-change-submit]');
  expect(page.text('[data-agent-control-not-saved]')).toContain('Page scripts was not saved');
  // Whoever moved the file (that is what the 409 said): the file is read again, in another state, under another etag.
  world.etag = 'e-moved';
  world.state = 'pending';
  world.text = 'agentControl:\n  terminals: false\n  files: false\n  ferretrySettings: true\n';
  await page.frame();
  expect(page.text('[data-agent-control-not-saved]'), 'the refusal is still said').toContain(
    'Page scripts was not saved',
  );
  // Flipping ANOTHER switch does not take it away.
  await page.click(flip('Browsers'));
  expect(page.text('[data-agent-control-not-saved]')).toContain('Page scripts was not saved');
  // Flipping THAT switch does.
  await page.click(flip('Page scripts'));
  expect(page.view.container.querySelector('[data-agent-control-not-saved]')).toBeNull();
});
