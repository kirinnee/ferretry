/**
 * WHAT A TAB DRAWS BESIDE ITS TITLE: a leading icon that says WHAT it is (the page's own favicon, a globe when it has none,
 * a terminal glyph, the glyph of the panel that owns it) and a trailing mark that says what it is DOING. Every status has its
 * own silhouette (an open ring, an arc, a ringed !, a triangle, a dashed ring) as well as its own colour, so none of them is
 * told by colour alone, and each carries its word for a screen reader and for the tooltip.
 */
import type { PanelInstanceGlyph, PanelInstanceStatus } from '@ferretry/kernel/manifest';
import {
  Activity,
  CalendarClock,
  CircleAlert,
  CircleDashed,
  Circle,
  Cpu,
  File,
  FileArchive,
  FileCode,
  FileImage,
  FileJson,
  FileLock,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  Folder,
  Gauge,
  Globe,
  Info,
  LayoutPanelTop,
  ListChecks,
  ListOrdered,
  Pencil,
  Plug,
  Sparkles,
  SquareTerminal,
  TriangleAlert,
  Users,
  ShieldCheck,
  ChartColumn,
} from 'lucide-react';
import { type ComponentType, useState } from 'react';
import { Spinner } from '../ui/spinner.tsx';
import { type PhoneTab, panelIdOf } from './ferret-workspace-model.ts';
import { type FileKind, fileKindOf } from './file-kind.ts';

type Icon = ComponentType<{ readonly size?: number; readonly 'aria-hidden'?: 'true'; readonly className?: string }>;

/** The panel ids this app knows an icon for (the ids `ferret-workspace-model.ts` names); any other panel gets the generic one. */
const PANEL_ICONS: Readonly<Record<string, Icon>> = {
  console: SquareTerminal,
  terminals: SquareTerminal,
  processes: Activity,
  browser: Globe,
  files: Folder,
  'ferret-agenda': CalendarClock,
  queue: ListOrdered,
  'cards-of-ferret': ListChecks,
  'ferret-info': Info,
  'ferret-runtime': Cpu,
  'ferret-warden': ShieldCheck,
  'mcp-servers': Plug,
  pack: Users,
  skills: Sparkles,
  usage: Gauge,
  insights: ChartColumn,
};
const FILE_ICONS: Readonly<Record<FileKind, Icon>> = {
  code: FileCode,
  data: FileJson,
  text: FileText,
  image: FileImage,
  archive: FileArchive,
  shell: FileTerminal,
  spreadsheet: FileSpreadsheet,
  lock: FileLock,
  file: File,
};
/** An open file's tab is keyed `ferrets.files:<path>`; the panel's own tab (`ferrets.files`) keeps the folder. */
const FILE_TAB = 'ferrets.files:';
const GLYPH_ICONS: Readonly<Record<PanelInstanceGlyph, Icon>> = {
  terminal: SquareTerminal,
  browser: Globe,
  file: FileText,
  job: Activity,
};

/** The icon for a panel id: its own, or the generic panel one. */
const panelIcon = (panelId: string): Icon => PANEL_ICONS[panelId] ?? LayoutPanelTop;

/** A panel's icon, drawn at the menu's size. */
export function PanelGlyph({ panelId, size = 14 }: { readonly panelId: string; readonly size?: number }) {
  const Glyph = panelIcon(panelId);
  return <Glyph aria-hidden="true" size={size} />;
}

/**
 * The status a tab shows: what its panel reported, `ended` for a finished one; for a panel that reports nothing, `working` while a
 * ferret or a job is using the instance (its own `inUse`) and `idle` otherwise.
 */
export type TabStatusKind = PanelInstanceStatus | 'ended';
export const statusOf = (tab: PhoneTab): TabStatusKind =>
  tab.state === 'ended' ? 'ended' : (tab.status ?? (tab.inUse === true ? 'working' : 'idle'));

/** A running activity is the shared spinner (its own turning arc, quiet under reduced motion), never a hand-turned icon. */
/** A SOLID dot, the shape every "unread" mark has: the ring of `CircleDot` read as an empty circle at 12 px. */
const NewDot: Icon = ({ size, className }) => (
  <Circle aria-hidden="true" className={`${className ?? ''} fill-current`} {...(size === undefined ? {} : { size })} />
);

const Working: Icon = ({ size, className }) => (
  <Spinner {...(size === undefined ? {} : { size })} {...(className === undefined ? {} : { className })} />
);

const STATUS: Readonly<
  Record<Exclude<TabStatusKind, 'idle'>, { readonly Mark: Icon; readonly word: string; readonly tone: string }>
> = {
  working: { Mark: Working, word: 'Working', tone: 'text-accent' },
  'needs-you': { Mark: CircleAlert, word: 'Needs you', tone: 'text-warn' },
  // A page a ferret opened and nobody has looked at: a solid dot in the accent colour (every other mark is a line shape), and the words say who opened it.
  new: { Mark: NewDot, word: 'New: a ferret opened this page', tone: 'text-accent' },
  error: { Mark: TriangleAlert, word: 'Error', tone: 'text-err' },
  ended: { Mark: CircleDashed, word: 'Ended', tone: 'text-muted' },
  // A pencil, not the spinner: nothing is running, a person's text is waiting for Save.
  unsaved: { Mark: Pencil, word: 'Unsaved changes', tone: 'text-fg' },
};

/** The word for a status, for a tooltip or a screen reader. A tab doing nothing says nothing: idle has no word and no mark. */
export const statusWord = (status: TabStatusKind): string => (status === 'idle' ? '' : STATUS[status].word);

/**
 * The trailing mark: its shape and colour for the status. It is drawn, not read: the tab's own button carries the word
 * (`aria-description`), so a tab's accessible NAME stays its title ("dev", never "dev Idle") for a screen reader, a test and a voice command.
 */
export function TabStatus({ tab }: { readonly tab: PhoneTab }) {
  const status = statusOf(tab);
  if (status === 'idle') return null;
  const { Mark, word, tone } = STATUS[status];
  return (
    <span
      className="inline-flex shrink-0 items-center"
      data-tab-status={status}
      data-status-word={word}
      aria-hidden="true"
    >
      <Mark aria-hidden="true" size={12} className={tone} />
    </span>
  );
}

/**
 * The leading icon. A browser page draws its own favicon; one the daemon could not read (or one that fails to decode, which
 * drops back to the globe at once) draws the neutral globe. A terminal draws the terminal glyph: the daemon's terminal view
 * names no foreground program, so there is no program icon to show.
 */
export function TabLeading({ tab }: { readonly tab: PhoneTab }) {
  const [failed, setFailed] = useState<string | undefined>(undefined);
  if (tab.favicon !== undefined && failed !== tab.favicon)
    return (
      <img
        alt=""
        aria-hidden="true"
        className="size-3.5 shrink-0 rounded-sm"
        data-tab-favicon=""
        height={14}
        src={tab.favicon}
        width={14}
        onError={() => setFailed(tab.favicon)}
      />
    );
  const Glyph = tab.key.startsWith(FILE_TAB)
    ? FILE_ICONS[fileKindOf(tab.key.slice(FILE_TAB.length))]
    : tab.glyph === undefined
      ? panelIcon(panelIdOf(tab.panel ?? tab.key))
      : GLYPH_ICONS[tab.glyph];
  return (
    <span
      className="inline-flex shrink-0 items-center text-muted"
      data-tab-glyph={tab.glyph ?? panelIdOf(tab.panel ?? tab.key)}
    >
      <Glyph aria-hidden="true" size={14} />
    </span>
  );
}
