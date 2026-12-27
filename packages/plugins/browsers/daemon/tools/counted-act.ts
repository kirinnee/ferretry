import { AsyncLocalStorage } from 'node:async_hooks';
import { type Actor, type KernelPorts, OP_EFFECTS, type TargetRef } from '@ferretry/kernel/contract';
import type { TabAct } from './sign-in-drive.ts';

/**
 * ONE GATE THAT COUNTS EVERY WRITE (docs/input-requests.md, "A sign-in is one request", fact 5). A sign-in run is judged on "nobody
 * but the Vault acted on the tab", so what acted must be known without naming a tool: this wraps the kernel's act runner ONCE, where
 * `buildBrowsers` hands the kernel to every piece below it. A tool that comes tomorrow, a route, a key press: if the act runner says
 * its op writes, it is on the list, and what nobody announced is `other`.
 *
 * - `fn` runs only for an act no hold refused, so a refused act is never on the list and there is nothing to take back.
 * - The act is "in flight" from just before `fn` to the end of it (also when it fails: a failed act may have moved the page).
 * - Who made it comes from the kernel's stamp on the permit, never from a tool: `ferret`, `warden` and `owner-tools` are the ferret's
 *   side (`other`); `owner-viewer` is the person (`owner`). The Vault's own typing does not pass here (it types through the page
 *   input target) and `owner-input` is the Vault's own hand, so it counts for nothing.
 * - Only a call's own announcement ({@link announcing}) makes a write more than `other`: `browser_click` names its selector and
 *   `browser_open` its address, for exactly the first write that call makes.
 * - The machine's own recovery windows run in {@link machineScope}: what the machine does to a page of its own is not the ferret's.
 * - A person LOOKING at the tab (the app sizing the picture, switching to a page) is not an act on it: {@link lookingActOf}, the
 *   same scope under its own name, put on where the route runs those two actions for a person.
 */
interface Scope {
  /** What the call said it would do, used by the first write it makes (or by every write, when `key` is set). */
  announced: TabAct | undefined;
  /** A call on no page of its own (an `open`) is listed under this key, the ferret's, for every write it makes. */
  readonly key?: string;
  readonly machine: boolean;
}

const scope = new AsyncLocalStorage<Scope>();

/** A call that announces its act: the first write it makes is that act (a click with its selector, an open with its address). */
export async function announcing<T>(act: TabAct, work: () => Promise<T>, key?: string): Promise<T> {
  return await scope.run(
    { announced: act, ...(key === undefined ? {} : { key }), machine: scope.getStore()?.machine === true },
    work,
  );
}

/** What the machine itself does to a page (its recovery, its change-password window) is no one's act on the tab. */
async function machineScope<T>(work: () => Promise<T>): Promise<T> {
  return await scope.run({ announced: undefined, machine: true }, work);
}

/** The ops whose effects include a write, from the kernel's own table (never a list of tools). */
const writes = (op: string): boolean =>
  (OP_EFFECTS as Readonly<Record<string, readonly string[]>>)[op]?.includes('writes') === true;

/** What this actor's write is, to a run watching the tab; `undefined`: it counts for nothing. */
function actOf(actor: Actor, announced: TabAct | undefined): TabAct | undefined {
  if (actor === 'owner-viewer') return { by: 'owner' };
  if (actor === 'owner-input') return undefined;
  return announced ?? { by: 'ferret', what: 'other' };
}

/** What the gate needs of the list. */
export interface ActCounter {
  begin(key: string, act: TabAct): { end(): void };
}

/** The kernel with its `act` counted; every other port stays the kernel's own, read live. */
export function withCountedActs(kernel: KernelPorts, counter: ActCounter): KernelPorts {
  const act: KernelPorts['act'] = async (target: TargetRef, op, fn) => {
    if (!writes(op)) return await kernel.act(target, op, fn);
    const store = scope.getStore();
    if (store?.machine === true) return await kernel.act(target, op, fn);
    return await kernel.act(target, op, async permit => {
      const announced = store?.announced;
      // One announcement is for one write (a second write of the same call is just a write), unless the call is on no page of its own.
      if (store !== undefined && store.key === undefined) store.announced = undefined;
      const counted = actOf(permit.actor, announced);
      const running = counted === undefined ? undefined : counter.begin(store?.key ?? target.key, counted);
      try {
        return await fn(permit);
      } finally {
        running?.end();
      }
    });
  };
  return new Proxy(kernel, {
    get: (ports, name) => (name === 'act' ? act : Reflect.get(ports, name, ports)),
  });
}

/**
 * The same act runner, with nothing counted: for a person's LOOK at the tab. The app sends `resize` (it sizes the picture to the
 * screen) and `activate-page` (it follows the page) only to show what is there; both are the op `navigate` to the kernel, so
 * without this a run would end "the owner took the tab over" when the owner only watched. Everything else a person does (navigate,
 * back, forward, reload, a click, keys, a take-over) still counts, and the holds refuse them as before: only the LIST changes.
 */
export function lookingActOf(act: KernelPorts['act']): KernelPorts['act'] {
  return machineActOf(act);
}

/** The same act runner, with the machine's scope on: for the machine's own recovery and change-password windows. */
export function machineActOf(act: KernelPorts['act']): KernelPorts['act'] {
  return (async (target, op, fn) => await machineScope(async () => await act(target, op, fn))) as KernelPorts['act'];
}
