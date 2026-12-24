import { describe, expect, it } from 'bun:test';
import { chmod, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OWN_KILL_ENV } from '../../../../contract/index.ts';
import { OWN_KILL_NAMES, ownKillLaunchParts, type OwnKillPorts } from '../../../../daemon/lib/own-kill/parts.ts';
import { parseDaemonStamp } from '../../../../daemon/lib/own-kill/daemon-stamp.ts';
import { ownKillScript } from '../../../../daemon/lib/own-kill/script.ts';

const FOLDER = '/home/u/.ferretry/state/agent-homes/own-kill';

function ports(
  over: Partial<OwnKillPorts> = {},
): OwnKillPorts & { published: { name: string; text: string; mode: number }[]; warnings: string[] } {
  const published: { name: string; text: string; mode: number }[] = [];
  const warnings: string[] = [];
  return {
    folder: FOLDER,
    isPrivate: async () => true,
    present: async () => true,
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

describe('the pkill and killall launch part', () => {
  it('writes the same text under both names, mode 0755, and puts the folder first with the one variable that says where', async () => {
    const p = ports();
    const parts = await ownKillLaunchParts(p).parts({} as never);
    expect(p.published.map(f => f.name)).toEqual([...OWN_KILL_NAMES]);
    expect(p.published.every(f => f.mode === 0o755 && f.text === p.published[0]?.text)).toBe(true);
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
    expect(p.published).toHaveLength(2);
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
    expect(changing.published).toHaveLength(4);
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

describe('the folder holds only the two programs', () => {
  it('after boot and any number of launches, a real folder lists exactly the two programs and nothing else, both plain executable files', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'fy-own-kill-folder-'));
    try {
      const source = ownKillLaunchParts(
        ports({
          folder,
          publish: async (name, text, mode) => {
            await writeFile(join(folder, name), text);
            await chmod(join(folder, name), mode);
          },
          present: async () => (await readdir(folder)).length === OWN_KILL_NAMES.length,
        }),
      );
      await source.refresh();
      await source.parts({} as never);
      await source.parts({} as never);
      expect(await source.folder()).toBe(folder);
      expect((await readdir(folder)).sort()).toEqual([...OWN_KILL_NAMES].sort());
      for (const name of OWN_KILL_NAMES) {
        const info = await stat(join(folder, name));
        expect(info.isFile()).toBe(true);
        expect(info.mode & 0o777).toBe(0o755);
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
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
    expect(p.published).toHaveLength(4);
    there = true;
    await source.parts({} as never);
    expect(p.published).toHaveLength(4);
  });

  it('writes the pair at boot with no launch, and says so when it cannot', async () => {
    const p = ports();
    await ownKillLaunchParts(p).refresh();
    expect(p.published.map(f => f.name)).toEqual([...OWN_KILL_NAMES]);
    const broken = ports({ isPrivate: async () => false });
    await ownKillLaunchParts(broken).refresh();
    expect(broken.warnings[0]).toContain('at boot');
  });

  it('the folder is answered after both files are there, and is undefined when they cannot be', async () => {
    const p = ports();
    expect(await ownKillLaunchParts(p).folder()).toBe(FOLDER);
    expect(p.published).toHaveLength(2);
    const broken = ports({ isPrivate: async () => false });
    expect(await ownKillLaunchParts(broken).folder()).toBeUndefined();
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
