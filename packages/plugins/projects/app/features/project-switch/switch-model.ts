/**
 * THE SWITCH SHEET AS DATA (no React, no storage): which projects it lists, in which order, and what a search keeps.
 *
 * Pins lead, then the ones used lately (newest activity first), then the rest by name. A search shows one flat list:
 * pinned first, then by name. Archived projects are set aside and never offered.
 */
import { z } from 'zod';
import type { ProjectInfo } from '../../../contract/index.ts';
import { isArchived } from '../archive/archive-model.ts';
import { projectLine } from '../../lib/project-line.ts';

/** The most pins one device keeps. */
export const MAX_PINS = 200;

/** The stored list: project keys in the order they were pinned. */
export const PinsSchema = z.array(z.string().min(1).max(256)).max(MAX_PINS);

/** One pin names one project on one machine: a project's id means something only on the machine that holds it. */
export const pinKey = (daemon: string, projectId: string): string => `${daemon}/${projectId}`;

/** The list with `key` pinned (added last) or, when it already is, unpinned. */
export const togglePin = (pins: readonly string[], key: string): readonly string[] =>
  pins.includes(key) ? pins.filter(pin => pin !== key) : [...pins, key].slice(-MAX_PINS);

/** Rows with the pinned ones first, in the order they were pinned, then the others in their own order. */
export const pinnedFirst = <Row>(rows: readonly Row[], pinPlace: (row: Row) => number): readonly Row[] => [
  ...rows.filter(row => pinPlace(row) >= 0).sort((a, b) => pinPlace(a) - pinPlace(b)),
  ...rows.filter(row => pinPlace(row) < 0),
];

/** How many "Recent" rows the sheet shows before the full list. */
export const RECENT_LIMIT = 5;

export interface SwitchRow {
  readonly project: ProjectInfo;
  readonly key: string;
  readonly pinned: boolean;
  /** The line under the name: its repository, else its folder. */
  readonly line: string;
  /** The project the person is looking at now. */
  readonly current: boolean;
}

type SwitchSectionId = 'pinned' | 'recent' | 'all' | 'results';

export interface SwitchSection {
  readonly id: SwitchSectionId;
  readonly title: string;
  readonly rows: readonly SwitchRow[];
}

const byName = (a: SwitchRow, b: SwitchRow): number =>
  a.project.name.localeCompare(b.project.name, undefined, { sensitivity: 'base' }) ||
  a.project.id.localeCompare(b.project.id);

const matches = (row: SwitchRow, query: string): boolean =>
  [row.project.name, row.line, row.project.path].some(text => text.toLowerCase().includes(query));

/** The sheet's sections for `query`. An empty list of sections means nothing matches. */
export const switchSections = (input: {
  readonly projects: readonly ProjectInfo[];
  readonly pins: readonly string[];
  readonly opened?: Readonly<Record<string, number>>;
  readonly daemon: string;
  readonly currentId: string;
  readonly query: string;
}): readonly SwitchSection[] => {
  const rows: readonly SwitchRow[] = input.projects
    .filter(project => !isArchived(project))
    .map(project => {
      const key = pinKey(input.daemon, project.id);
      return {
        project,
        key,
        pinned: input.pins.includes(key),
        line: projectLine(project),
        current: project.id === input.currentId,
      };
    });
  const query = input.query.trim().toLowerCase();
  const pinned = rows.filter(row => row.pinned).sort((a, b) => input.pins.indexOf(a.key) - input.pins.indexOf(b.key));
  if (query !== '') {
    const found = [...pinned, ...rows.filter(row => !row.pinned).sort(byName)].filter(row => matches(row, query));
    return found.length === 0 ? [] : [{ id: 'results', title: 'Results', rows: found }];
  }
  const rest = rows.filter(row => !row.pinned);
  const lastActive = (row: SwitchRow): number =>
    Math.max(Date.parse(row.project.lastActivity ?? '') || 0, input.opened?.[row.key] ?? 0);
  const recent = rest
    .filter(row => lastActive(row) > 0)
    .sort((a, b) => lastActive(b) - lastActive(a))
    .slice(0, RECENT_LIMIT);
  const all = rest.filter(row => !recent.includes(row)).sort(byName);
  const sections: readonly SwitchSection[] = [
    { id: 'pinned', title: 'Pinned', rows: pinned },
    { id: 'recent', title: 'Recent', rows: recent },
    { id: 'all', title: recent.length === 0 && pinned.length === 0 ? 'All projects' : 'All', rows: all },
  ];
  return sections.filter(section => section.rows.length > 0);
};
