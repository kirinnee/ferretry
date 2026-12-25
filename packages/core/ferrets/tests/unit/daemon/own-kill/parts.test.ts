import { describe, expect, it } from 'bun:test';
import { OWN_KILL_ENV } from '../../../../contract/index.ts';
import { ownFyGoneScript, ownFyScript, runnableAt } from '../../../../daemon/lib/own-kill/fy-script.ts';
import {
  OWN_KILL_PAIR,
  ownKillLaunchParts,
  ownKillNames,
  type OwnKillPorts,
} from '../../../../daemon/lib/own-kill/parts.ts';
import { parseDaemonStamp } from '../../../../daemon/lib/own-kill/daemon-stamp.ts';
import { ownKillScript } from '../../../../daemon/lib/own-kill/script.ts';

const FOLDER = '/home/u/.ferretry/state/agent-homes/own-kill';
const CLIENT = '/opt/ferretry/bin/fy';
/** The text of the third file for a path that is plain: the helper's `undefined` is only for a path that is not. */
const fyText = (path: string): string => ownFyScript(path) ?? '';

function ports(
  over: Partial<OwnKillPorts> = {},
): OwnKillPorts & { published: { name: string; text: string; mode: number }[]; warnings: string[] } {
  const published: { name: string; text: string; mode: number }[] = [];
  const warnings: string[] = [];
  return {
    folder: FOLDER,
    isPrivate: async () => true,
    present: async () => true,
    clientProgram: () => CLIENT,
    runnable: async () => true,
    clientName: () => 'fy',
    publish: async (name, text, mode) => {
      published.push({ name, text, mode });
    },
    daemon: async () => ({ pid: 4242, start: '987654' }),
    daemonPath: () => '/usr/local/bin:/usr/bin:/bin',
    warn: (message, fields) => warnings.push(`${message} ${JSON.stringify(fields)}`),
    ...over,
    published,
    warnings,
  };
}

describe('the pkill, killall and fy launch part', () => {
  it('writes the same text under pkill and killall, the fy text under fy, mode 0755, and puts the folder first with the one variable that says where', async () => {
    const p = ports();
    const parts = await ownKillLaunchParts(p).parts({} as never);
    expect(p.published.map(f => f.name)).toEqual([...ownKillNames('fy')]);
    expect(p.published.every(f => f.mode === 0o755)).toBe(true);
    expect(p.published[1]?.text).toBe(p.published[0]?.text);
    expect(p.published[2]?.text).toBe(ownFyScript(CLIENT));
    expect(parts).toEqual([
      { kind: 'pane-env', plugin: 'ferrets', env: { [OWN_KILL_ENV]: FOLDER }, pathPrepend: [FOLDER] },
    ]);
  });

  it('is an optional part, and writes again only when the text changed (a restarted daemon is a new stamp)', async () => {
    const p = ports();
    const source = ownKillLaunchParts(p);
    expect(source.required).not.toBe(true);
    await source.parts({} as never);
    await source.parts({} as never);
    expect(p.published).toHaveLength(3);
    let pid = 1;
    const changing = ports({
      daemon: async () => {
        pid += 1;
        return { pid, start: '1' };
      },
    });
    const again = ownKillLaunchParts(changing);
    await again.parts({} as never);
    await again.parts({} as never);
    expect(changing.published).toHaveLength(6);
  });

  it('the third file is named by the identity, not by hand: a made-up client name is the file name', async () => {
    const p = ports({ clientName: () => 'fz', clientProgram: () => '/opt/x/bin/fz' });
    await ownKillLaunchParts(p).parts({} as never);
    expect(p.published.map(f => f.name)).toEqual([...ownKillNames('fz')]);
    expect(p.published[2]?.text).toBe(ownFyScript('/opt/x/bin/fz'));
  });

  it('a name that cannot be read, or is not one plain file name, means no third file and never a refused start', async () => {
    for (const clientName of [
      () => {
        throw new Error('no identity');
      },
      () => '../x',
      () => 'a/b',
      () => '',
    ]) {
      const p = ports({ clientName });
      expect(await ownKillLaunchParts(p).parts({} as never)).toHaveLength(1);
      expect(p.published.map(f => f.name)).toEqual([...OWN_KILL_PAIR]);
    }
  });

  it('a path beside the daemon where no runnable file stands counts as none: no dead path is ever written', async () => {
    const gone = ports({ runnable: async () => false, present: async names => names.length === 1 });
    await ownKillLaunchParts(gone).parts({} as never);
    expect(gone.published[2]?.text).toBe(ownFyGoneScript());
    const never = ports({ runnable: async () => false, present: async () => false });
    await ownKillLaunchParts(never).parts({} as never);
    expect(never.published.map(f => f.name)).toEqual([...OWN_KILL_PAIR]);
  });

  it('a runnable file counts only when the lookup in the one folder answers exactly that file (never one found on a PATH, never a throw)', async () => {
    const asked: [string, readonly string[]][] = [];
    const answering =
      (found: string | undefined) => async (name: string, options: { readonly directories: readonly string[] }) => {
        asked.push([name, options.directories]);
        return found;
      };
    expect(await runnableAt('/opt/five/bin/fy', answering('/opt/five/bin/fy'))).toBe(true);
    expect(asked).toEqual([['fy', ['/opt/five/bin']]]);
    expect(await runnableAt('/opt/five/bin/fy', answering('/usr/bin/fy'))).toBe(false);
    expect(await runnableAt('/opt/five/bin/fy', answering(undefined))).toBe(false);
    expect(
      await runnableAt('/opt/five/bin/fy', async () => {
        throw new Error('no lookup');
      }),
    ).toBe(false);
  });

  it('no client beside the daemon: where a file of ours stands it says so and ends 127; without one, none is written', async () => {
    const gone = ports({ clientProgram: () => undefined, present: async names => names.length === 1 });
    await ownKillLaunchParts(gone).parts({} as never);
    expect(gone.published.map(f => f.name)).toEqual([...ownKillNames('fy')]);
    expect(gone.published[2]?.text).toBe(ownFyGoneScript());
    expect(ownFyGoneScript()).toContain('exit 127');
    expect(ownFyGoneScript()).toContain('>&2');
    const never = ports({ clientProgram: () => undefined, present: async () => false });
    await ownKillLaunchParts(never).parts({} as never);
    expect(never.published.map(f => f.name)).toEqual([...OWN_KILL_PAIR]);
    expect(never.warnings.filter(w => w.includes('client'))).toHaveLength(1);
  });

  it('a client that comes back after it was gone is written into the file again', async () => {
    let client: string | undefined;
    const p = ports({ clientProgram: () => client, present: async () => true });
    const source = ownKillLaunchParts(p);
    await source.parts({} as never);
    client = CLIENT;
    await source.parts({} as never);
    expect(p.published.at(-1)?.text).toBe(ownFyScript(CLIENT));
  });

  it('follows the program: a client that moved is written into fy again, and none found leaves the pair alone with one log line', async () => {
    let client: string | undefined = CLIENT;
    const asked: (readonly string[])[] = [];
    const p = ports({
      clientProgram: () => client,
      present: async names => {
        asked.push(names);
        return true;
      },
    });
    const source = ownKillLaunchParts(p);
    await source.parts({} as never);
    client = '/nix/profile/bin/fy';
    await source.parts({} as never);
    // A third launch with nothing changed writes nothing and asks whether all three files are still there.
    await source.parts({} as never);
    expect(p.published.filter(f => f.name === 'fy').map(f => f.text)).toEqual([
      fyText(CLIENT),
      fyText('/nix/profile/bin/fy'),
    ]);
    const none = ports({ clientProgram: () => undefined, present: async () => false });
    const noneSource = ownKillLaunchParts(none);
    const parts = await noneSource.parts({} as never);
    await noneSource.parts({} as never);
    expect(parts).toHaveLength(1);
    expect(none.published.map(f => f.name)).toEqual([...OWN_KILL_PAIR]);
    expect(none.warnings.filter(w => w.includes('client'))).toHaveLength(1);
    expect(asked.at(-1)).toEqual([...ownKillNames('fy')]);
  });

  it('a folder that is not private, or a file that cannot be written, starts the ferret without the pair and says so once per launch', async () => {
    const notPrivate = ports({ isPrivate: async () => false });
    expect(await ownKillLaunchParts(notPrivate).parts({} as never)).toEqual([]);
    expect(notPrivate.published).toEqual([]);
    expect(notPrivate.warnings[0]).toContain('the folder is not private');
    const broken = ports({
      publish: async () => {
        throw new Error('disk full');
      },
    });
    expect(await ownKillLaunchParts(broken).parts({} as never)).toEqual([]);
    expect(broken.warnings[0]).toContain('disk full');
  });
});

describe('a start that cannot read the daemon’s own PATH', () => {
  for (const [why, daemonPath] of [
    ['a refused launch-guard fact', () => undefined],
    ['an empty one', () => ''],
    ['one of blanks', () => '  '],
  ] as const) {
    it(`leaves the part out (${why}): no PATH folder, so the start is exactly the one without it, and says so once`, async () => {
      const p = ports({ daemonPath });
      const parts = await ownKillLaunchParts(p).parts({} as never);
      expect(parts).toEqual([]);
      expect(p.warnings).toHaveLength(1);
      expect(p.warnings[0]).toContain("the daemon's own PATH cannot be read");
    });
  }

  it('puts the folder first when the daemon’s PATH is readable', async () => {
    const parts = await ownKillLaunchParts(ports()).parts({} as never);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ kind: 'pane-env', pathPrepend: [FOLDER] });
  });
});

describe('the files stay in place (S6) and the daemon’s number is fresh (M3)', () => {
  it('writes the pair again when a file is gone, at the next launch', async () => {
    let there = true;
    const p = ports({ present: async () => there });
    const source = ownKillLaunchParts(p);
    await source.parts({} as never);
    there = false;
    await source.parts({} as never);
    expect(p.published).toHaveLength(6);
    there = true;
    await source.parts({} as never);
    expect(p.published).toHaveLength(6);
  });

  it('writes the pair at boot with no launch, and says so when it cannot', async () => {
    const p = ports();
    await ownKillLaunchParts(p).refresh();
    expect(p.published.map(f => f.name)).toEqual([...ownKillNames('fy')]);
    const broken = ports({ isPrivate: async () => false });
    await ownKillLaunchParts(broken).refresh();
    expect(broken.warnings[0]).toContain('at boot');
  });

  it('a restarted daemon (a new source) writes fy again AT BOOT for the client it finds now, with no launch: ferrets that live on follow an update', async () => {
    const before = ports({ clientProgram: () => '/old/bin/fy' });
    await ownKillLaunchParts(before).refresh();
    expect(before.published.find(f => f.name === 'fy')?.text).toBe(ownFyScript('/old/bin/fy'));
    // The daemon was updated and restarted: a new source, the same folder, the old files still there (present answers true).
    const after = ports({ clientProgram: () => '/new/bin/fy' });
    await ownKillLaunchParts(after).refresh();
    expect(after.published.map(f => f.name)).toEqual([...ownKillNames('fy')]);
    expect(after.published.find(f => f.name === 'fy')?.text).toBe(ownFyScript('/new/bin/fy'));
  });

  it('the folder is answered after both files are there, and is undefined when they cannot be', async () => {
    const p = ports();
    expect(await ownKillLaunchParts(p).folder()).toBe(FOLDER);
    expect(p.published).toHaveLength(3);
    const broken = ports({ isPrivate: async () => false });
    expect(await ownKillLaunchParts(broken).folder()).toBeUndefined();
  });
});

describe('the fy text', () => {
  it('runs the client by its absolute path with exec, and an apostrophe stays one word', () => {
    expect(ownFyScript('/opt/ferretry/bin/fy')).toBe(
      "#!/bin/sh\n# Ferretry's own client: the one this daemon belongs to, first on a ferret's PATH.\nexec '/opt/ferretry/bin/fy' \"$@\"\n",
    );
    expect(ownFyScript("/o'p/fy")).toContain("exec '/o'\\''p/fy' \"$@\"");
  });

  it('refuses a path that is not absolute or holds a control character, and an absent one', () => {
    expect(ownFyScript(undefined)).toBeUndefined();
    expect(ownFyScript('fy')).toBeUndefined();
    expect(ownFyScript('./fy')).toBeUndefined();
    expect(ownFyScript('/a\nb/fy')).toBeUndefined();
    expect(ownFyScript('/a\u007fb/fy')).toBeUndefined();
  });
});

describe('the script text', () => {
  it('is fixed by its seams: the same inputs give the same bytes, and a seam with a control character is refused', () => {
    const seams = { stem: 'ferretry_fleet', scopePrefix: 'ferretry-agent' };
    expect(ownKillScript(seams)).toBe(ownKillScript(seams));
    expect(() => ownKillScript({ ...seams, stem: 'a\nb' })).toThrow('unprintable');
  });

  it('writes the daemon in as digits only, and an apostrophe in a seam stays one word', () => {
    const text = ownKillScript({ stem: "x'y", scopePrefix: 'p', daemon: { pid: 12.9, start: '12ab34' } });
    expect(text).toContain("DPID='12'");
    expect(text).toContain("DSTART='1234'");
    expect(text).toContain("STEM='x'\\''y'");
  });

  it('never reads who it is from the environment', () => {
    const text = ownKillScript({ stem: 'ferretry_fleet', scopePrefix: 'ferretry-agent' });
    expect(text).not.toContain('FERRETRY_OWN_KILL');
    expect(text).not.toMatch(/\$\{?FY_/u);
  });
});

describe('the daemon stamp', () => {
  it('reads the pid and field 22 after the LAST parenthesis, however odd the name is', () => {
    const fields = Array.from({ length: 30 }, (_, i) => String(i + 3));
    const line = (name: string): string => `4242 (${name}) S ${fields.slice(1).join(' ')}`;
    // the start time is field 22: the 20th word after the closing parenthesis (the state, S, is the first)
    const expected = { pid: 4242, start: fields[19] ?? '' };
    expect(parseDaemonStamp(line('bun'))).toEqual(expected);
    expect(parseDaemonStamp(line('a) (b c'))).toEqual(expected);
    expect(parseDaemonStamp('garbage')).toBeUndefined();
    expect(parseDaemonStamp('4242 (x) S 1 2')).toBeUndefined();
  });
});
