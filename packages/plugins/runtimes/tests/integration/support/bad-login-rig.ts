import { expect } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FreshDaemon } from '../../support/fresh-daemon.ts';

/**
 * What the rows about ONE BAD LOGIN FILE share: a real `fyd` on a bare machine, invented names, no secret anywhere. A file of rows
 * boots ONE daemon and gives every row its own login or its own runtime names, so rows that share a starting state do not boot a
 * daemon each; a row whose START is the thing under test (a restart, a first file that never checked) is last in its file.
 */
export const CLEAN =
  'allowAutoMove: false\nstore: environment\nharness: claude-code\nenv:\n  SYNTHETIC_ONE: fixture-one\n';
export const OTHER = CLEAN.replace('fixture-one', 'fixture-two');
const PROFILE = 'claude-starter';

const NOT_YAML = 'harness: [this is not\n';
/** What each way of being bad does to a login file (letting one in again that was taken out of the automatic moves waits), and the state the daemon must name for it. */
export const BAD = {
  held: { of: (text: string) => text.replace('allowAutoMove: false\n', ''), state: 'pending' },
  broken: { of: (text: string) => `${text}${NOT_YAML}`, state: 'invalid' },
} as const;
export type How = keyof typeof BAD;

export const rig = (daemon: () => FreshDaemon) => {
  const file = async (route: string) => await daemon().call('GET', `/v1/config/file?path=${encodeURIComponent(route)}`);
  const put = async (route: string, text: string): Promise<void> => {
    const done = await daemon().call('PUT', '/v1/config/file', { path: route, text });
    expect(done.status, done.text).toBe(200);
  };
  const apply = async (change: unknown) => {
    const staged = await daemon().call('POST', '/v1/runtimes/proposals', { change });
    if (staged.status !== 200) return staged;
    return await daemon().call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  };
  const applied = async (change: unknown): Promise<void> => {
    const done = await apply(change);
    expect(done.status, `${JSON.stringify(change)}: ${done.text}\n${daemon().logs().slice(-2000)}`).toBe(200);
  };
  /** A runtime added the way a person adds one. */
  const add = async (name: string, credential: string): Promise<void> =>
    await applied({ kind: 'runtime.put', name, credential, profile: PROFILE, create: true, addAnother: true });
  /** A runtime that is just a file (cheap), the way a hand edit makes one. */
  const seed = async (name: string, credential: string): Promise<void> =>
    await put(`runtimes/${name}.yaml`, `login: ${credential}\nprofile: ${PROFILE}\n`);
  const names = async (prefix: string): Promise<string[]> =>
    ((await daemon().call('GET', '/v1/runtimes')).json.runtimes as { name: string }[])
      .map(row => row.name)
      .filter(name => name.startsWith(prefix))
      .toSorted();
  const eventually = async <T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> => {
    const deadline = Date.now() + 30_000;
    let value = await read();
    while (!done(value) && Date.now() < deadline) {
      await Bun.sleep(250);
      value = await read();
    }
    return value;
  };
  const stateOf = async (id: string): Promise<string | undefined> =>
    (await file(`logins/${id}.yaml`)).json?.state as string | undefined;
  /** Write the login's file on disk by hand and wait until the daemon names the state the row is about. */
  const writeBy = async (id: string, text: string, state: string): Promise<void> => {
    await Bun.write(path.join(daemon().home, `config/logins/${id}.yaml`), text);
    expect(
      await eventually(
        () => stateOf(id),
        seen => seen === state,
      ),
    ).toBe(state);
  };
  const breakLogin = async (id: string, how: How, base: string = CLEAN): Promise<void> =>
    await writeBy(id, BAD[how].of(base), BAD[how].state);
  /** Every file on the machine, outside its config folder, the kernel's record and its logs, that holds `needle`. */
  const holding = async (needle: string): Promise<string[]> => {
    const found: string[] = [];
    for (const relative of new Bun.Glob('**/*').scanSync({ cwd: daemon().home, onlyFiles: true, dot: true })) {
      if (relative.startsWith('config/') || relative.startsWith('state/kernel/') || relative.startsWith('logs/'))
        continue;
      const text = await readFile(path.join(daemon().home, relative), 'utf8').catch(() => '');
      if (text.includes(needle)) found.push(relative);
    }
    return found.toSorted();
  };
  /** The owner's yes to the one change a login file holds. */
  const confirm = async (id: string): Promise<void> => {
    const status = await daemon().call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).find(
      item => item.path === `logins/${id}.yaml`,
    );
    expect(held, status.text).toBeDefined();
    const done = await daemon().call('POST', '/v1/config/confirm', { path: held?.path, etag: held?.etag });
    expect(done.status, done.text).toBe(200);
  };
  /** No wrapper holds the word a stand-in carries. */
  const noStandIn = async (): Promise<string[]> => {
    const wrappers = [...new Bun.Glob('**/bin/*').scanSync({ cwd: daemon().home, onlyFiles: true })];
    for (const wrapper of wrappers) {
      const text = await readFile(path.join(daemon().home, wrapper), 'utf8');
      expect(text, wrapper).not.toContain('NOT_READ');
      expect(text, wrapper).not.toContain('not-read');
    }
    return wrappers;
  };
  return {
    file,
    put,
    apply,
    applied,
    add,
    seed,
    names,
    eventually,
    stateOf,
    writeBy,
    breakLogin,
    holding,
    confirm,
    noStandIn,
  };
};
