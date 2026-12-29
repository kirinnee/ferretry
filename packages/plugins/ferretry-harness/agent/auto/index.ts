/**
 * AUTO'S LOOK AT ONE CALL: the rules read its text (`lib/`), the disk says where its paths lead and what git knows (`adapters/`), and the rules are
 * asked again of the real paths. The answer goes beside the agent's question; the daemon decides by the setting of now.
 */
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { type AutoMeta, type AutoRule, MAX_AUTO_FOLDERS } from '../../contract/index.ts';
import { linkedAt, really, reallyNamed } from './adapters/disk.ts';
import { changesKept, Loss, onlyBuilt } from './adapters/kept.ts';
import { isGoneWith, isThere, landsAt, Made, newPiece } from './adapters/made.ts';
import { Outside } from './adapters/outside.ts';
import { linksIn, names, rootsOf } from './adapters/patterns.ts';
import { innerWorktree, plainPush, projectOf, siblingHolding } from './adapters/repository.ts';
import { type Call, judgeCall } from './lib/call.ts';
import type { Relied, Verdict } from './lib/judge.ts';
import { DEEP, front, isPattern, isPiece, touches } from './lib/pattern.ts';
import {
  absolute,
  folderOf,
  holdsFolder,
  holdsKey,
  isBuilt,
  inOpen,
  isPrecious,
  type Place,
  removing,
  SCRATCH,
  sharedFolder,
  within,
  writing,
} from './lib/places.ts';

export interface AutoLook {
  (call: Call): Promise<AutoMeta['auto']>;
  /** A person said yes to this very call, and it has not run yet. */
  readonly allowed?: (call: Call) => Promise<void>;
  /** A call that was let go has ended. */
  readonly ended?: () => Promise<void>;
}

export interface AutoOptions {
  /** The ferret's folder. */
  readonly cwd: string;
  /** The environment its commands see. */
  readonly vars: Readonly<Record<string, string>>;
  /** The transcript a ferret in free mode is told to edit. */
  readonly transcript?: string;
  /** How many loaded files it keeps in mind, when not the usual number. */
  readonly remembers?: number;
  /** The folders for things thrown away, when they are not the usual ones. */
  readonly scratch?: readonly string[];
}

/** The most paths of one call that are looked up, and the most loaded files kept in mind. */
const MAX_PATHS = 400;
const MAX_LOADED = 1_000;

/** Why the act asks at the place the path really has. */
function ruleAt(act: Relied['act'], real: string, place: Place): AutoRule | undefined {
  if (act === 'read') return holdsKey(real, place) ? 'keys' : undefined;
  if (act === 'move') return writing(real, place) ?? (holdsFolder(real, place) ? 'delete-many' : undefined);
  return act === 'write' || act === 'link' ? writing(real, place) : removing(real, act === 'remove-all', place);
}

export function createAuto(options: AutoOptions): AutoLook {
  const made = new Made();
  const outside = new Outside();
  const loaded = new Set<string>();
  const said: Place = {
    folder: options.cwd,
    home: options.vars.HOME ?? homedir(),
    stateHome: options.vars.FY_HOME,
    scratch: options.scratch ?? [...(options.vars.TMPDIR === undefined ? [] : [options.vars.TMPDIR]), ...SCRATCH],
    transcript: options.transcript,
  };
  const real = async (path: string): Promise<string> => (await really(path)) ?? path;
  /**
   * Where each of them lies is asked ONCE, as the agent starts: a link that stands in the place of the ferret's folder later would make whatever it
   * leads to the ferret's own.
   */
  const start = (async (): Promise<Place> => {
    const folder = await real(said.folder);
    const home = await real(said.home);
    return {
      folder,
      home,
      stateHome: said.stateHome === undefined ? undefined : await real(said.stateHome),
      // A folder for things thrown away is never one that holds the home or the work.
      scratch: (await Promise.all(said.scratch.map(real))).filter(
        each => !`${folder}/`.startsWith(`${each}/`) && !`${home}/`.startsWith(`${each}/`),
      ),
      transcript: said.transcript === undefined ? undefined : await real(said.transcript),
    };
  })();
  const placeNow = async (more: readonly string[]): Promise<Place> => ({
    ...(await start),
    // Both spellings: a command may use the name it was given or the real one.
    folders: [said.folder, ...more],
    made: outside.paths,
    loaded: [...loaded],
  });

  /**
   * Why a delete in the project asks: it would take what git has not kept. `whole`: with everything beneath, or `new`: only what git does not know.
   * `inside` takes the worktrees that go with it.
   */
  const loses = async (at: string, whole: 'all' | 'new', folder: string, inside: Set<string>): Promise<boolean> => {
    if (made.covers(at)) return false;
    if (whole !== 'new' && isBuilt(at, folder)) return !(await onlyBuilt(at, folder));
    const loss = new Loss(path => made.covers(path, true));
    if (!(await (whole === 'new' ? loss.none(at, false) : loss.none(at)))) return true;
    for (const each of loss.inside) inside.add(each);
    return false;
  };

  /** Whether nothing would be lost with a thing that is moved: the ferret made it, or git has it. What was only moved stays what it was. */
  const isOwn = async (
    at: string,
    place: Place,
    makes: ReadonlySet<string>,
    strays: ReadonlySet<string>,
  ): Promise<boolean> => {
    if (touches(at, strays)) return false;
    if (made.covers(at, false, makes)) return true;
    // A pattern is no name: each thing it finds has to be the ferret's, or kept by git (the repository itself never is).
    const found = isPattern(at) ? await names(at) : undefined;
    for (const each of found ?? []) if (each !== at && !(await isOwn(each, place, makes, strays))) return false;
    const root = folderOf(at, place);
    return root !== undefined && !(await loses(at, 'all', root, new Set()));
  };

  /**
   * What a yes for one other project covers: new things in it, and writing over what git has there. No thing that was only linked, moved or removed, no
   * key and no database, nothing of the repository itself but what git writes, and no project that lies inside it.
   */
  const isOpen = async (at: string, act: Relied['act'], root: string, git: boolean): Promise<boolean> => {
    if (act !== 'write') return false;
    const found = isPattern(at) ? await names(at) : [at];
    if (found === undefined) return false;
    for (const each of found) {
      if ((await projectOf(each)) !== root) return false;
      if (git) continue;
      if (isPrecious(each) || within(each, `${root}/.git`)) return false;
      if ((await isThere(each)) && (await loses(each, 'all', root, new Set()))) return false;
    }
    return true;
  };

  /** One look with what is known of other worktrees so far; `at` is the path that made it ask. */
  const look = async (call: Call, place: Place, inside: Set<string>): Promise<Verdict> => {
    const verdict = judgeCall(call, place);
    for (const path of verdict.loaded) loaded.add(path);
    // The newest is what it starts next.
    for (const oldest of loaded) if (loaded.size > (options.remembers ?? MAX_LOADED)) loaded.delete(oldest);
    if (verdict.rule !== undefined) return verdict;
    const stops = (rule: AutoRule, at?: string): Verdict => ({
      rule,
      ...(at === undefined ? {} : { at }),
      relies: [],
      pushes: [],
      loaded: [],
    });
    const once = [
      ...new Map(
        verdict.relies.map(each => [`${each.act} ${each.path} ${each.from ?? ''} ${each.git === true}`, each]),
      ).values(),
    ];
    if (once.length > MAX_PATHS) return stops('unread');
    // A pattern is no name: each one that it finds is judged, by its real place.
    const finds: Relied[] = [];
    for (const { path, act } of [...once]) {
      if (!isPattern(path) || !/^(?:read|write|over|move|remove|remove-all)$/u.test(act)) continue;
      // Everything in a folder is each thing in it.
      const whole = await really(path.replace(/\/\*\*$/u, '/*'));
      if (whole === undefined) continue;
      const takes = act.startsWith('remove') || act === 'move';
      // Most shells read two stars as one: a file that would be replaced is looked for so.
      const known = await names(act === 'over' ? whole.replaceAll('**', '*') : whole);
      if (known === undefined && takes && !made.covers(whole) && !isBuilt(whole, place.folder)) {
        // What git holds everything in, at any depth; git itself says nothing of it.
        const last = basename(whole);
        if (/^[.*?[{!@+\\]/u.test(last) && isPiece(last, '.git')) return stops('lose-work');
        if (act !== 'move' && sharedFolder(whole, place) !== undefined) return stops('delete-outside');
        if (!whole.includes('**')) return stops('unread');
      }
      // A program that looks through folders passes links by.
      const found = known ?? (whole.includes(DEEP) ? await rootsOf(whole) : await linksIn(whole));
      if (found === undefined && takes) return stops('unread');
      for (const each of found ?? []) {
        // A link on the way is gone through; one at the end is itself what is taken.
        const isEnd = !path.endsWith('/') && each.split('/').length === whole.split('/').length;
        const leads = await (takes && isEnd ? reallyNamed(each) : really(each));
        // A link that only may be meant, and leads nowhere, holds nothing up.
        if (leads === undefined && (act === 'read' || known === undefined)) continue;
        if (leads === undefined) return stops('unread');
        if (act === 'over') {
          if (isPrecious(leads) && !made.covers(leads, true) && !isBuilt(leads, place.folder))
            return stops('lose-work');
          continue;
        }
        const rule = ruleAt(act, leads, place);
        if (rule !== undefined) return stops(rule, leads);
        if (act === 'read') continue;
        finds.push({ path: leads, act });
        if (leads !== each) once.push({ path: leads, act });
      }
      if (once.length > MAX_PATHS) return stops('unread');
    }
    const makes = new Set<string>();
    const takes = new Set<string>();
    /** What it names and may make in something of its own elsewhere. */
    const named: string[] = [];
    /** The real place of each path that is taken away or made. */
    const places = new Map<string, string>();
    /** What this command moves that is not the ferret's own, where it lands. */
    const strays = new Set<string>();
    for (const { path, act, from, git } of once) {
      if (act === 'stand') {
        // A folder this very command makes is not there yet.
        const isMade = once.some(each => each.act === 'write' && within(path, each.path));
        if (!isMade && !(await isThere(path))) return stops('unread');
        continue;
      }
      if (act === 'stood') {
        if (!(await isThere(path))) return stops('steps');
        continue;
      }
      if (act === 'plain') {
        const name = await reallyNamed(from ?? path);
        const rest = path.slice((from ?? path).length);
        if (name === undefined || (await really(path)) !== absolute(`${name}${rest}`, '/')) return stops('steps');
        continue;
      }
      if (act === 'changed' || act === 'new') {
        if (place.open !== undefined) return stops('lose-work');
        const at = (await really(path)) ?? path;
        // What git does not know in there may be anybody's.
        if (act === 'new' && outside.holds(at)) return stops('lose-work');
        const isKept = act === 'changed' ? await changesKept(at) : !(await loses(at, 'new', place.folder, inside));
        if (!isKept) return stops('lose-work');
        continue;
      }
      if (act === 'over') {
        // Of a pattern each name was asked about, the very name among them.
        if (isPattern(path)) continue;
        const at = (await really(path)) ?? path;
        if (!made.covers(at) && !isBuilt(at, place.folder) && (await isThere(at))) return stops('lose-work');
        continue;
      }
      // With a slash at its end the name means what it leads to.
      const at =
        (act.startsWith('remove') || act === 'move') && !path.endsWith('/')
          ? await reallyNamed(path)
          : act === 'link'
            ? await linkedAt(path)
            : await really(path);
      if (at === undefined && act === 'read') continue;
      const rule = at === undefined ? 'unread' : ruleAt(act, at, place);
      if (rule !== undefined) return stops(rule, at);
      if (act === 'read') continue;
      // Nothing stands where the ferret's folder was: a link by its name would make another folder the ferret's own.
      if (act === 'link' && at !== undefined && holdsFolder(at, place) && !(await isThere(at)))
        return stops('delete-many');
      if (at !== undefined && place.open !== undefined && inOpen(at, place)) {
        if (!(await isOpen(at, act, place.open, git === true))) return stops('write-outside');
        continue;
      }
      const shared = at === undefined ? undefined : sharedFolder(at, place);
      const root = at === undefined ? undefined : (shared ?? folderOf(at, place));
      if (at === undefined || root === undefined) continue;
      if (outside.holds(at)) {
        if (git === true) continue;
        const isWritten = act === 'write' || act === 'link';
        // What this command moves in there and then removes was never named.
        const isMovedIn = !isWritten && once.some(each => each.act === 'write' && each.from !== undefined);
        if (isMovedIn || !(await outside.isFree(at))) return stops(isWritten ? 'write-outside' : 'delete-outside');
        if (act === 'write' && from === undefined) named.push(at);
        continue;
      }
      places.set(path, at);
      if (act === 'move') continue;
      if (act === 'write' || act === 'link') {
        const moved = from === undefined ? undefined : await reallyNamed(from);
        if (moved === undefined || (await isOwn(moved, place, makes, strays))) {
          // A pattern that finds something writes into what stands there: nothing is made.
          const first = isPattern(at) && (await names(at))?.length !== 0 ? undefined : await newPiece(at, root);
          if (first !== undefined) makes.add(first);
        } else for (const lands of await landsAt(moved, at, makes, strays)) strays.add(lands);
      } else if (touches(at, strays)) return stops(shared === undefined ? 'lose-work' : 'delete-outside');
      else if (shared !== undefined) takes.add(at);
      else if (![...makes].some(each => within(front(at), each)))
        if (await loses(at, 'all', root, inside)) return stops('lose-work');
    }
    // Last, for a command may make a thing and remove it.
    for (const at of takes) if (!(await made.holds(at, makes))) return stops('delete-outside');
    for (const push of verdict.pushes) if (!(await plainPush(push))) return stops('publish');
    // This look only asks what a yes would cover: nothing is made by it.
    if (place.open !== undefined) return verdict;
    // In the order of the command: what is removed and then made again is the ferret's.
    const kept = new Set<string>();
    const taken = new Set<string>();
    for (const { path, act } of verdict.relies) {
      const at = places.get(path);
      if (at === undefined) continue;
      if (act === 'write' || act === 'link') {
        for (const first of [...makes, ...taken]) if (within(at, first)) kept.add(first);
      } else if (act === 'move' || act.startsWith('remove')) {
        // Whether it runs or not, this one stays the ferret's when it is made again.
        if (made.covers(at) && !isPattern(at)) taken.add(at);
        made.forget(at);
        for (const first of kept) if (isGoneWith(first, at)) kept.delete(first);
      }
    }
    made.add(kept, strays);
    await outside.hopes(named);
    return { ...verdict, relies: [...verdict.relies, ...finds] };
  };

  /** The one other project it writes in, when a yes for that alone would let it go. */
  const onlyIn = async (
    call: Call,
    { rule }: Verdict,
    at: string | undefined,
    place: Place,
  ): Promise<{ readonly only?: string }> => {
    if (rule !== 'write-outside' || call.kind !== 'execute' || at === undefined) return {};
    const open = await projectOf(at);
    // Never one that holds the home or the ferret's own folder.
    if (open === undefined || [place.folder, place.home].some(each => within(each, open))) return {};
    const { rule: other, pushes, relies } = await look(call, { ...place, open }, new Set());
    const isMoved = relies.some(({ act, from }) => act === 'move' || (act === 'write' && from !== undefined));
    return other === undefined && pushes.length === 0 && !isMoved ? { only: open } : {};
  };

  const answers = async (call: Call): Promise<AutoMeta['auto']> => {
    const more: string[] = [];
    await made.looksAgain();
    await outside.looksAgain();
    for (;;) {
      const place = await placeNow(more);
      const folders = new Set(more);
      const verdict = await look(call, place, folders);
      if (verdict.rule === undefined) {
        for (const { path, act } of verdict.relies) {
          if (/^(?:read|stand|stood|plain)$/u.test(act)) continue;
          const inner = await innerWorktree((await really(path)) ?? path, place.folder);
          if (inner !== undefined) folders.add(inner);
        }
        return folders.size > MAX_AUTO_FOLDERS ? { asks: 'unread' } : { goes: true, folders: [...folders] };
      }
      const outside = verdict.at === undefined ? undefined : await really(verdict.at);
      const sibling = outside === undefined ? undefined : await siblingHolding(outside, place.folder);
      if (sibling === undefined || more.includes(sibling) || more.length >= MAX_AUTO_FOLDERS)
        return { asks: verdict.rule, ...(await onlyIn(call, verdict, outside, place)) };
      more.push(sibling);
    }
  };
  /** What the call writes, wherever that lies; nothing when it asks for another reason too, or moves what may not be the ferret's. */
  const writesOf = async (call: Call): Promise<readonly string[]> => {
    const place = await placeNow([]);
    if (judgeCall(call, place).rule !== 'write-outside') return [];
    const { rule, relies } = judgeCall(call, { ...place, made: ['/'] });
    if (rule !== undefined || relies.some(({ act, from }) => act === 'move' || (act === 'write' && from !== undefined)))
      return [];
    return relies.filter(({ act, path }) => act === 'write' && !isPattern(path)).map(({ path }) => path);
  };

  return Object.assign(answers, {
    allowed: async (call: Call): Promise<void> => await outside.hopes(await writesOf(call)),
    ended: () => outside.ended(),
  });
}
