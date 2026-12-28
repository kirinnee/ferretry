/**
 * WHAT THE COMMAND NOW READ PUTS ON THE DISK ITSELF. The disk is asked before the command runs, so nobody can look yet where a link of this very
 * command leads, nor one that a copy or an unpacker brings: such a path asks, or is looked at in the place it comes from. Pure.
 */
import { posix } from 'node:path';
import { absolute, UNKNOWN, within } from './places.ts';

/** What the disk is still to be asked. */
export interface Asked {
  readonly path: string;
  /** `stood`: it must be there before the command. `plain`: no link may lie between the name it is carried from and the path. */
  readonly act: 'stood' | 'plain';
  readonly from?: string;
}

const isPattern = (name: string): boolean => /[*?[]/u.test(name) || name.includes(UNKNOWN);

/** Every name a path goes through on its way, and what is still to come behind it. */
function wayOf(path: string): readonly { readonly at: string; readonly rest: string }[] {
  const pieces = path.split('/').filter(piece => piece !== '' && piece !== '.');
  return pieces.map((_piece, index) => ({
    at: absolute(pieces.slice(0, index + 1).join('/'), '/'),
    rest: pieces.slice(index + 1).join('/'),
  }));
}

/** The first folder of a path that is known by its whole name. */
function knownPart(path: string): string {
  const pieces = path.split('/');
  const at = pieces.findIndex(isPattern);
  return at === -1 ? path : pieces.slice(0, at).join('/');
}

export class Unseen {
  private readonly links = new Set<string>();
  private readonly carried: { readonly at: string; readonly from: string }[] = [];
  private readonly folders = new Set<string>();

  /** A link by this name leads nobody knows where. */
  link(at: string): void {
    this.links.add(at);
  }

  /** What stands at `from` comes to stand at `at`, its links with it. */
  carry(at: string, from: string): void {
    // What this command itself put on the way to it cannot be followed twice.
    const isPut = (name: string): boolean => this.links.has(name) || this.carried.some(each => each.at === name);
    if (wayOf(from).some(step => isPut(step.at))) this.links.add(at);
    else this.carried.push({ at, from: absolute(from, '/') });
  }

  /** Files that nobody has seen come into this folder. */
  bring(folder: string): void {
    this.folders.add(folder);
  }

  /**
   * What must be asked of the disk before this path is used, or nothing when no answer would do. `named`: the act is on the name alone, so only the
   * way to it counts.
   */
  asks(opened: string, named = false): readonly Asked[] | undefined {
    if (this.links.size + this.carried.length + this.folders.size === 0) return [];
    // With a slash at its end the name means what it leads to.
    const path = named && !/(?:^|\/)\.{0,2}$/u.test(opened) ? posix.dirname(opened) : opened;
    const way = wayOf(path);
    const isAt = (at: string, name: string): boolean =>
      at === name || (isPattern(posix.basename(at)) && posix.dirname(at) === posix.dirname(name));
    if (way.some(({ at }) => [...this.links].some(link => isAt(at, link)))) return undefined;
    const found: Asked[] = [];
    for (const { at, from } of this.carried)
      for (const step of way) {
        if (!isAt(step.at, at)) continue;
        // Onto a folder that stands there it is carried INTO it, by its own name.
        const base = isPattern(posix.basename(from)) ? posix.dirname(from) : from;
        const [first = '', ...behind] = step.rest.split('/');
        const rests = first === posix.basename(from) ? [step.rest, behind.join('/')] : [step.rest];
        for (const rest of rests) {
          const there = rest === '' ? base : knownPart(`${base}/${rest}`);
          found.push({ act: 'plain', from: base, path: there }, ...this.brought(there));
        }
      }
    return [...found, ...this.brought(knownPart(path).replace(/\/\.$/u, ''))];
  }

  private brought(path: string): readonly Asked[] {
    const at = absolute(path, '/');
    return [...this.folders].some(folder => at !== folder && within(at, folder)) ? [{ act: 'stood', path }] : [];
  }
}
