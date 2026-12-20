/**
 * ONE ROW FOR THE SAME PROJECT ON SEVERAL MACHINES (owner Q3 = (a)).
 *
 * Each machine keeps its own project record and its own board; nothing here makes a shared store. The app already
 * reads every paired machine, so the phone does the matching: two records are "the same project" when their repos
 * are the same set, or one set sits inside the other (`repos[].remote`, which the daemon writes as
 * `https://<host>/<owner>/<name>`, never as typed).
 *
 * THE RULES, ALL PURE:
 * - An address is `host/owner/name`, lower-cased, without `.git` or a trailing slash. A remote that is not an address
 *   (missing, or not an absolute URL) is ignored.
 * - A project with NO address is never grouped: it stays its own row. Matching such projects by name is the owner's
 *   choice to make later, and is not done here.
 * - A repo from elsewhere (`extraRepos`) is named by a folder on its machine, but it stores the remote it was added with, so that
 *   address counts like any repo's: the same project on another machine joins this one by it. One with no readable remote has none.
 * - A project joins a row only against the row's FIRST member: its address set and that member's are equal, or one is
 *   inside the other. Never through a chain: a folder of many repos cannot bridge two projects that share nothing with
 *   each other into one row by way of a third.
 * - A group holds at most one project per machine. A second project of one machine that shares an address (the daemon
 *   refuses that clash, but a list may still say it) stays its own row rather than hiding a project behind a chip.
 * - Groups are decided in daemon-id order, so every device reading the same machines draws the same rows. Only the
 *   ORDER of what is drawn follows the reader: this machine first, then the others as the daemon list has them.
 * - A machine that was never read adds nothing. One that is unreachable keeps what it last answered, greyed, with
 *   when it was last read.
 */
import type { ProjectInfo } from '../../contract/index.ts';

/** What one machine last said about its projects. `projects` is `null` when it never said anything. */
export interface MachineProjects {
  readonly daemon: string;
  /** The machine's name as the owner knows it. */
  readonly machine: string;
  /** Whether the machine answers now. */
  readonly reachable: boolean;
  readonly projects: readonly ProjectInfo[] | null;
  /** When `projects` was last read successfully (ms since the epoch); `null` when it never was. */
  readonly readAt: number | null;
}

/** One machine's copy of a project: what a chip opens. */
export interface MachineChip {
  readonly daemon: string;
  readonly machine: string;
  readonly project: ProjectInfo;
  readonly reachable: boolean;
  /** When this copy was last read; shown beside a greyed chip. */
  readonly lastSeenAt: number | null;
  /** The copy on the machine the reader is looking at. */
  readonly here: boolean;
}

/** One row of the list: the same project, however many machines hold it. */
export interface ProjectGroup {
  /** Stable for the row: the machine and id of its first chip. */
  readonly key: string;
  /** Chips in a stable order: this machine first, then the others as the daemon list has them. */
  readonly chips: readonly MachineChip[];
  /** The chip the row opens: this machine's copy when it has one, else the first. */
  readonly primary: MachineChip;
}

/** `https://GitHub.com/Owner/Name.git` -> `github.com/owner/name`; `undefined` for anything that is not an address. */
export const repoAddress = (remote: string | undefined): string | undefined => {
  if (remote === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(remote);
  } catch {
    return undefined;
  }
  const path = url.pathname
    .replace(/\/+$/u, '')
    .replace(/\.git$/iu, '')
    .replace(/^\/+/u, '');
  if (url.host === '' || path === '') return undefined;
  return `${url.host}/${path}`.toLowerCase();
};

/** The addresses of every repo a project holds, once each. */
export const projectAddresses = (project: ProjectInfo): ReadonlySet<string> => {
  const found = new Set<string>();
  for (const repo of [...(project.repos ?? []), ...(project.extraRepos ?? [])]) {
    const address = repoAddress(repo.remote);
    if (address !== undefined) found.add(address);
  }
  return found;
};

interface Draft {
  /** The first member's addresses, fixed when the row is made: what every later project is held against. */
  readonly addresses: ReadonlySet<string>;
  readonly members: Member[];
}

/** Whether one address set is the other, or sits inside it. */
const nested = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  return [...small].every(address => big.has(address));
};

interface Member {
  readonly chip: MachineChip;
  /** Position in the reader's order: this machine's projects first, then the others', each as listed. */
  readonly order: number;
}

/** The reader's order of machines: `here` first, then the rest as given. */
const readerOrder = (machines: readonly MachineProjects[], here: string): readonly MachineProjects[] => [
  ...machines.filter(machine => machine.daemon === here),
  ...machines.filter(machine => machine.daemon !== here),
];

const byDaemon = (a: MachineProjects, b: MachineProjects): number =>
  a.daemon < b.daemon ? -1 : a.daemon > b.daemon ? 1 : 0;

/** The rows of the Projects list across `machines`, read from the machine `here`. */
export const groupProjects = (machines: readonly MachineProjects[], here: string): readonly ProjectGroup[] => {
  const members = new Map<MachineProjects, readonly Member[]>();
  let order = 0;
  for (const machine of readerOrder(machines, here)) {
    members.set(
      machine,
      (machine.projects ?? []).map(project => ({
        order: order++,
        chip: {
          daemon: machine.daemon,
          machine: machine.machine,
          project,
          reachable: machine.reachable,
          lastSeenAt: machine.readAt,
          here: machine.daemon === here,
        },
      })),
    );
  }

  const drafts: Draft[] = [];
  for (const machine of [...machines].sort(byDaemon)) {
    for (const member of members.get(machine) ?? []) {
      const addresses = projectAddresses(member.chip.project);
      const joined =
        addresses.size === 0
          ? undefined
          : drafts.find(
              draft =>
                nested(addresses, draft.addresses) &&
                !draft.members.some(other => other.chip.daemon === member.chip.daemon),
            );
      if (joined === undefined) {
        drafts.push({ addresses, members: [member] });
      } else {
        joined.members.push(member);
      }
    }
  }

  return drafts
    .map(draft => [...draft.members].sort((a, b) => a.order - b.order))
    .sort((a, b) => (a[0]?.order ?? 0) - (b[0]?.order ?? 0))
    .map(sorted => {
      const chips = sorted.map(member => member.chip);
      const primary = chips.find(chip => chip.here) ?? (chips[0] as MachineChip);
      return { key: `${chips[0]?.daemon}/${chips[0]?.project.id}`, chips, primary };
    });
};

/** Whether a row shows its chips: it is on more than one machine, or on one that is not the one being read. */
export const showsChips = (group: ProjectGroup): boolean => group.chips.length > 1 || !group.primary.here;
