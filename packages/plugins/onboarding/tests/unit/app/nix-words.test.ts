import { describe, expect, it } from 'bun:test';
import type { NixLook, ToolRow, ToolsView } from '../../../contract/index.ts';
import { installLine, installRows, planOf } from '../../../app/features/express/express-tools.ts';
import {
  fromWords,
  nixBox,
  nixFacts,
  nixRow,
  nixThereWords,
  skipWords,
  thenWords,
  whereWords,
  noBoxLine,
  offeredWords,
  nixUsable,
  offLine,
  passwordFromLine,
} from '../../../app/features/host-tools/nix-words.ts';
import { NIX_SEARCH_PATH } from '../../../daemon/lib/nix-recipes.ts';
import { defaultWay, initialTicks, needsPassword, whatRuns } from '../../../app/features/host-tools/tools-model.ts';

const look = (more: Partial<NixLook> = {}): NixLook => ({
  there: false,
  ours: false,
  fits: true,
  prelude: [],
  end: [],
  install: { version: '2.36.1', sizeMb: 400 },
  way: 'nix',
  ...more,
});
const row = (id: string, more: Partial<ToolRow> = {}): ToolRow =>
  ({
    id,
    label: id === 'chrome' ? 'Google Chrome' : id,
    use: 'for',
    need: 'recommended',
    state: 'missing',
    get: { command: 'x', from: [] },
    nixGet: { command: 'nix x', from: ['x'], root: false },
    ...more,
  }) as ToolRow;
const view = (nix: NixLook | undefined, tools: ToolRow[], more: Partial<ToolsView> = {}): ToolsView =>
  ({ platform: 'linux', manager: 'apt', tools, prelude: [], end: [], ...(nix ? { nix } : {}), ...more }) as ToolsView;
const rows = [row('tmux'), row('git'), row('chrome')];

describe('nix words, Custom', () => {
  it('has a ticked box where Nix is the way, an unticked one where the read says system (a Mac), none where it does not fit', () => {
    expect(nixBox(look())?.ticked).toBe(true);
    expect(nixBox(look({ way: 'system' }))?.ticked).toBe(false);
    expect(nixBox(look({ fits: false, reason: 'No room.', way: 'system' }))).toBeUndefined();
    expect(nixBox(look({ there: true }))?.title).toBe('Use the Nix on this computer');
    expect(nixBox(look({ chosen: 'system' }))?.ticked).toBe(false);
  });
  it('says the lines under and beside the box', () => {
    expect(noBoxLine('apt', 'Nix needs systemd, which this computer does not run.')).toBe(
      'Uses apt. Nix does not fit here: nix needs systemd, which this computer does not run.',
    );
    expect(offLine('apt')).toBe('Off: everything but Chrome comes from apt, this computer’s own packages.');
  });
  it('says where a row comes from, for the way chosen', () => {
    const git = row('git', { from: { nix: 'nix', system: 'apt' } });
    expect(fromWords(git, 'nix')).toBe('from Nix');
    expect(fromWords(git, 'system')).toBe('from apt');
    expect(fromWords(row('chrome', { from: { nix: 'google', system: 'google' } }), 'nix')).toBe('from Google');
    expect(fromWords(row('git'), 'nix')).toBeUndefined();
  });
  it('never ticks an offered row (Chromium from Nix)', () => {
    expect(initialTicks(view(look(), [row('tmux'), row('chrome', { offered: true })]))).toEqual(['tmux']);
  });
});

describe('nix words, Express', () => {
  it('names Nix first when Nix is the way and is not there', () => {
    expect(installLine(planOf(view(look(), rows)))).toBe('Installs Nix, tmux, git and Chrome. A few minutes, 1.5 GB.');
  });
  it('uses the Nix of this computer, never apt, when it was there before', () => {
    expect(installLine(planOf(view(look({ there: true }), [row('tmux'), row('git')])))).toBe(
      'Installs tmux and git with the Nix on this computer.',
    );
  });
  it('follows the read’s way: a Mac says system and Express names Homebrew', () => {
    expect(installLine(planOf(view(look({ way: 'system' }), [row('tmux')], { manager: 'brew' })))).toBe(
      'Installs tmux with Homebrew. A minute or two.',
    );
    expect(planOf(view(look({ way: 'system' }), [row('tmux')]))?.via).toBe('system');
  });
  it('does not promise Nix from a kept choice where Nix fits no more', () => {
    expect(planOf(view(look({ chosen: 'nix', fits: false, reason: 'No room.' }), [row('tmux')]))?.via).toBe('system');
  });
  it('draws the Nix rows of the working list, left out with its reason as a neutral dash', () => {
    const job = (nix: NonNullable<ToolsView['job']>['nix']): ToolsView['job'] =>
      ({ id: 'j', state: 'running', tools: [{ id: 'tmux', state: 'installing' }], nix }) as ToolsView['job'];
    expect(installRows(view(look(), rows, { job: job({ state: 'ready' }) })).map(r => [r.words, r.state])).toEqual([
      ['Nix is ready', 'done'],
      ['Installing tmux', 'now'],
    ]);
    const left = installRows(
      view(look(), rows, { job: job({ state: 'left-out', why: 'The Nix installer stopped.' }) }),
    )[0];
    expect(left).toEqual({
      id: 'nix',
      words: 'Nix was left out, so we use apt',
      state: 'left-out',
      reason: 'The Nix installer stopped.',
    });
  });
});

describe('nix words, a row that is only offered', () => {
  const chrome = row('chrome', { offered: true, from: { nix: 'google', system: 'google' }, sizeMb: { nix: 2000 } });
  it('says why Chrome was left out where Nix was there before us, a Mac with Homebrew included', () => {
    expect(offeredWords(chrome, 'apt', true)).toBe(
      'Google’s Chrome needs apt, so we left it out. Tick it to install it.',
    );
    expect(offeredWords(chrome, 'dnf', true)).toContain('needs dnf');
    expect(offeredWords(chrome, 'brew', true)).toContain('needs Homebrew');
  });
  it('offers Chromium with its size where Google has no Chrome', () => {
    const none = row('chrome', { offered: true, from: { nix: 'nix' }, sizeMb: { nix: 2000 } });
    expect(offeredWords(none, 'none', false)).toBe(
      'Google has no Chrome for this system. Chromium from Nix: about 2 GB.',
    );
  });
  it('builds the password line from what really installs, and the dash row has no "so we use" without a manager', () => {
    const git = row('git', { from: { nix: 'nix', system: 'apt' } });
    const tmux = row('tmux', { from: { nix: 'nix', system: 'apt' } });
    expect(passwordFromLine([tmux, git, row('chrome', { from: { nix: 'google', system: 'google' } })], 'nix')).toBe(
      'From Nix: tmux, git. From Google: Chrome.',
    );
    expect(passwordFromLine([row('git')], 'nix')).toBeUndefined();
    expect(nixRow('left-out', undefined).words).toBe('Nix was left out');
    expect(nixRow('left-out', 'apt').words).toBe('Nix was left out, so we use apt');
  });
});

describe('the password is asked only where something runs as root', () => {
  const pw = { computer: 'studio', user: 'anna' };
  const nixRow = (id: string, root: boolean): ToolRow =>
    row(id, { nixGet: { command: `nix ${id}`, from: [id], root } });
  const v = (more: Partial<NixLook>, tools: ToolRow[]): ToolsView =>
    view(look({ prelude: [], end: [], ...more } as Partial<NixLook>), tools, { password: pw } as Partial<ToolsView>);
  it('asks for the system way, for Nix not there, and for a root row; not for Nix there with nothing as root', () => {
    expect(needsPassword(v({}, [nixRow('git', false)]), ['git'], 'system')).toBe(true);
    expect(needsPassword(v({ prelude: ['flock'] }, [nixRow('git', false)]), ['git'], 'nix')).toBe(true);
    expect(needsPassword(v({ there: true }, [nixRow('git', false)]), ['git'], 'nix')).toBe(false);
    expect(needsPassword(v({ there: true }, [nixRow('chrome', true)]), ['chrome'], 'nix')).toBe(true);
    expect(needsPassword(view(look(), [row('git')]), ['git'], 'system')).toBe(false);
  });
  it('shows the Nix lines in What runs, empty before and after where Nix is there', () => {
    const lines = whatRuns(v({ prelude: ['A'], end: ['Z'] }, [nixRow('git', false)]), ['git'], 'nix');
    expect(lines?.lines).toBe('A\nnix git\nZ');
    expect(whatRuns(v({ there: true }, [nixRow('git', false)]), ['git'], 'nix')?.lines).toBe('nix git');
  });
});

describe('one way: what runs and what is sent never differ', () => {
  it('draws nixGet in the way nix and get in the way system, and ticks by the way', () => {
    const both = row('git', {
      get: { command: 'apt git', from: ['git'] },
      nixGet: { command: 'nix git', from: ['git'], root: true },
    });
    const v = view(look({ prelude: ['P'], end: ['E'] } as Partial<NixLook>), [both]);
    expect(whatRuns(v, ['git'], 'nix')?.lines).toBe('P\nnix git\nE');
    expect(whatRuns(v, ['git'], 'system')?.lines).toBe('apt git');
    const onlyNix = row('git', {
      get: { byHand: 'sudo apt install git' } as never,
      nixGet: { command: 'nix git', from: ['git'], root: false },
    });
    expect(initialTicks(view(look(), [onlyNix]))).toEqual(['git']);
    expect(initialTicks(view(look({ way: 'system' }), [onlyNix]))).toEqual([]);
  });
});

describe('a broken Nix is left alone, said on both pages', () => {
  const half = look({
    fits: false,
    half: { began: true },
    reason: 'Nix is half installed on this computer.',
    way: 'system',
  });
  it('says so in Custom and on the Express card, and finds a Nix that is only in the person’s own profile', () => {
    expect(noBoxLine('apt', half.reason, { began: true })).toBe(
      'Nix is half installed on this computer, so we use apt.',
    );
    expect(installLine(planOf(view(half, [row('tmux')])))).toBe(
      'Installs tmux with apt. A minute or two. Nix is half installed on this computer, so we use apt.',
    );
    expect(noBoxLine('apt', half.reason, { began: false })).toBe(
      'Nix is half installed on this computer, so nothing is installed for you. The line to run yourself is below.',
    );
    expect(NIX_SEARCH_PATH).toContain('$HOME/.nix-profile/bin');
  });
});

describe('ONE way, from the read: Nix that does not fit is the system way whatever was chosen', () => {
  const chosenNix = { chosen: 'nix' as const };
  it('draws and sends the system way after a broken-off install and with too little room', () => {
    const broke = look({
      ...chosenNix,
      fits: false,
      way: 'system',
      half: { began: true },
      reason: 'Nix is half installed on this computer.',
    });
    const noRoom = look({
      ...chosenNix,
      fits: false,
      way: 'system',
      reason: 'This needs about 1 GB and only 0.3 GB are free.',
    });
    for (const l of [broke, noRoom]) {
      expect(defaultWay(view(l, [row('tmux')]))).toBe('system');
      expect(planOf(view(l, [row('tmux')]))?.via).toBe('system');
    }
    expect(defaultWay(view(look(chosenNix), [row('tmux')]))).toBe('nix');
    expect(defaultWay(view(undefined, [row('tmux')]))).toBeUndefined();
  });
  it('shows no box and only the read’s sentence where Nix answers but cannot be used (case 2)', () => {
    const two = look({
      there: true,
      fits: false,
      way: 'system',
      reason: 'Ferretry’s home folder has a name Nix cannot use.',
    });
    expect(nixBox(two)).toBeUndefined();
    expect(noBoxLine('apt', two.reason, undefined, true)).toBe('Ferretry’s home folder has a name Nix cannot use.');
  });
});

describe('the sentence of cases 2 and 3 stands where nothing can be ticked', () => {
  it('is drawn from the read alone, so it has no need of a ticked row', () => {
    const three = look({
      fits: false,
      way: 'system',
      half: { began: false },
      reason: 'Nix is half installed on this computer.',
    });
    expect(nixUsable(three)).toBe(false);
    expect(noBoxLine('apt', three.reason, three.half, three.there)).toContain('Nix is half installed on this computer');
  });
});

describe('nix words, the Nix step', () => {
  const folder = { nix: '/nix', programs: '/home/sam/.local/share/ferretry/nix/0954f7ee2f6b/profile' };
  it('says the three facts, the folder of Ferretry’s programs as the daemon names it, and asks only where sudo asks', () => {
    expect(nixFacts(look({ folder }), true)).toEqual([
      { label: 'Goes to', value: '/nix, for the whole computer' },
      { label: 'Size', value: 'About 400 MB with the programs' },
      { label: 'Programs folder', value: folder.programs },
      { label: 'Asks', value: 'Your computer’s password, once' },
    ]);
    expect(nixFacts(look({ folder }), false).map(fact => fact.label)).toEqual(['Goes to', 'Size', 'Programs folder']);
    // no folder from the daemon: nothing is guessed
    expect(nixFacts(look(), false).map(fact => fact.label)).toEqual(['Goes to', 'Size']);
  });
  it('says what follows the press, and the done row of a Nix that was there', () => {
    expect(thenWords(['tmux', 'git', 'Chrome'])).toBe('Then it installs tmux, git and Chrome.');
    expect(thenWords(['tmux', 'git'])).toBe('Then it installs tmux and git.');
    expect(thenWords(['tmux'])).toBe('Then it installs tmux.');
    expect(skipWords(true)).toBe('If you skip this, tmux stays missing and no ferret can start.');
    expect(skipWords(false)).toBe('If you skip this, these programs stay missing.');
    expect(nixThereWords(look({ there: true, version: '2.30.0', folder }))).toBe(
      'Nix 2.30.0 is already on this computer, in /nix. Your Nix settings stay as they are.',
    );
  });
  it('says where a program goes: Ferretry’s own folder for Nix, the system’s for the rest, nothing when the daemon names none', () => {
    const git = row('git', { from: { nix: 'nix', system: 'apt' } });
    expect(whereWords(git, 'nix', look({ folder }), 'apt')).toBe(`Ferretry’s own folder: ${folder.programs}`);
    expect(whereWords(git, 'system', look({ folder }), 'apt')).toBe('The system’s own folders, put there by apt.');
    expect(
      whereWords(row('chrome', { from: { nix: 'google', system: 'google' } }), 'nix', look({ folder }), 'apt'),
    ).toBe('The system’s own folders, put there by apt.');
    expect(whereWords(git, 'nix', look(), 'apt')).toBeUndefined();
    expect(whereWords(row('git'), 'nix', look({ folder }), 'apt')).toBeUndefined();
  });
});
