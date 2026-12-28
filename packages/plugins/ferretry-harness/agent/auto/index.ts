/**
 * AUTO'S LOOK AT ONE CALL: the rules read its text (`lib/`), the disk says where its paths lead and what git knows (`adapters/`), and the rules are
 * asked again of the real paths. The answer goes beside the agent's question; the daemon decides by the setting of now.
 */
import { homedir } from 'node:os';
import { type AutoMeta, type AutoRule, MAX_AUTO_FOLDERS } from '../../contract/index.ts';
import { linkedAt, really, reallyNamed } from './adapters/disk.ts';
import { innerWorktree, plainPush, siblingHolding } from './adapters/repository.ts';
import { type Call, judgeCall } from './lib/call.ts';
import type { Relied, Verdict } from './lib/judge.ts';
import { holdsKey, type Place, removing, SCRATCH, writing } from './lib/places.ts';

export type { Call } from './lib/call.ts';
export type AutoLook = (call: Call) => Promise<AutoMeta['auto']>;

export interface AutoOptions {
  /** The ferret's folder. */
  readonly cwd: string;
  /** The environment its commands see. */
  readonly vars: Readonly<Record<string, string>>;
  /** The transcript a ferret in free mode is told to edit. */
  readonly transcript?: string;
  /** The folders for things thrown away, when they are not the usual ones. */
  readonly scratch?: readonly string[];
}

/** The most paths of one call that are looked up. */
const MAX_PATHS = 400;

/** Why the act asks at the place the path really has. */
function ruleAt(act: Relied['act'], real: string, place: Place): AutoRule | undefined {
  if (act === 'read') return holdsKey(real, place) ? 'keys' : undefined;
  if (act === 'write' || act === 'link') return writing(real, place);
  if (act === 'run') return writing(real, place) === undefined ? undefined : 'unknown';
  return removing(real, act === 'remove-all', place);
}

export function createAuto(options: AutoOptions): AutoLook {
  const said: Place = {
    folder: options.cwd,
    home: options.vars.HOME ?? homedir(),
    stateHome: options.vars.FY_HOME,
    scratch: options.scratch ?? [...(options.vars.TMPDIR === undefined ? [] : [options.vars.TMPDIR]), ...SCRATCH],
    transcript: options.transcript,
  };
  const real = async (path: string): Promise<string> => (await really(path)) ?? path;
  const placeNow = async (more: readonly string[]): Promise<Place> => {
    const folder = await real(said.folder);
    const home = await real(said.home);
    return {
      folder,
      // Both spellings: a command may use the name it was given or the real one.
      folders: [said.folder, ...more],
      home,
      stateHome: said.stateHome === undefined ? undefined : await real(said.stateHome),
      // A folder for things thrown away is never one that holds the home or the work.
      scratch: (await Promise.all(said.scratch.map(real))).filter(
        each => !`${folder}/`.startsWith(`${each}/`) && !`${home}/`.startsWith(`${each}/`),
      ),
      transcript: said.transcript === undefined ? undefined : await real(said.transcript),
    };
  };

  /** One look with what is known of other worktrees so far; `at` is the path that made it ask. */
  const look = async (call: Call, place: Place): Promise<Verdict> => {
    const verdict = judgeCall(call, place);
    if (verdict.rule !== undefined) return verdict;
    const once = [...new Map(verdict.relies.map(each => [`${each.act} ${each.path}`, each])).values()];
    if (once.length > MAX_PATHS) return { rule: 'unread', relies: [], pushes: [] };
    for (const { path, act } of once) {
      const at = act.startsWith('remove')
        ? await reallyNamed(path)
        : act === 'link'
          ? await linkedAt(path)
          : await really(path);
      if (at === undefined && act === 'read') continue;
      const rule = at === undefined ? 'unread' : ruleAt(act, at, place);
      if (rule !== undefined) return { rule, ...(at === undefined ? {} : { at }), relies: [], pushes: [] };
    }
    for (const push of verdict.pushes) if (!(await plainPush(push))) return { rule: 'publish', relies: [], pushes: [] };
    return verdict;
  };

  return async call => {
    const more: string[] = [];
    for (;;) {
      const place = await placeNow(more);
      const verdict = await look(call, place);
      if (verdict.rule === undefined) {
        const folders = new Set(more);
        for (const { path, act } of verdict.relies) {
          if (act === 'read' || act === 'run') continue;
          const inner = await innerWorktree((await really(path)) ?? path, place.folder);
          if (inner !== undefined) folders.add(inner);
        }
        return folders.size > MAX_AUTO_FOLDERS ? { asks: 'unread' } : { goes: true, folders: [...folders] };
      }
      const outside = verdict.at === undefined ? undefined : await really(verdict.at);
      const sibling = outside === undefined ? undefined : await siblingHolding(outside, place.folder);
      if (sibling === undefined || more.includes(sibling) || more.length >= MAX_AUTO_FOLDERS)
        return { asks: verdict.rule };
      more.push(sibling);
    }
  };
}
