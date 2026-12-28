/**
 * THE APP HOOKS PROJECTS OFFERS (§5.2; `@ferretry/app`'s `useAppHook`, a provider's `shell.hooks`).
 *
 * The Create-a-project flow lets a person connect a GitHub account without leaving it. The connect card (the consent
 * words, the code to type at GitHub, the quiet polls, the passkey press) is Git accounts' to draw and to own, and
 * Projects does not depend on Git accounts, so Projects OFFERS the hook below and Git accounts PROVIDES it, over its own
 * client on one daemon. The name and the shape are the whole agreement.
 *
 * FAIL CLOSED. With no provider (Git accounts not installed, not allowed on that daemon, or two plugins giving the
 * name), the flow says that connecting is not available here and still lets the person pick accounts that exist.
 *
 * The value is plain data and functions (no framework type: this is a contract). `panel` is a component; the flow
 * renders it as one and passes it {@link ProjectsConnectAccountProps}.
 */

/** The connect-a-GitHub-account card, as the flow draws it. Provided by Git accounts. */
export const PROJECTS_CONNECT_ACCOUNT_HOOK = 'projects.connect-account' as const;

/** What the flow gives the card. */
export interface ProjectsConnectAccountProps {
  /** How many accounts are connected, so the button can say "another". */
  readonly connected: number;
  /** Called once with the id of the account GitHub has approved and the daemon now holds. */
  readonly onConnected: (accountId: string) => void;
  /**
   * The one GitHub login this step needs (B5-19 S7), when it knows it. The card names it, and approval by anyone else is
   * refused and not stored. Absent, any account may be connected, as before.
   */
  readonly expectedLogin?: string;
}

/** `projects.connect-account`: the card as a component (`props` in, a React node out; the flow renders it as one). */
export interface ProjectsConnectAccount {
  readonly panel: (props: ProjectsConnectAccountProps) => unknown;
  /** The provider confirms its public key record through its own client; Projects has no reverse dependency. */
  readonly projectKeyStatus?: (project: string, accounts: readonly string[]) => Promise<ProjectKeyStatus>;
  /** Said under a linked account when this computer has no `gh` for its ferrets, with the press that gets it; draws nothing while it has one. */
  readonly ghMissing?: () => unknown;
}

export type ProjectKeyStatus =
  | { readonly phase: 'ready' }
  | { readonly phase: 'waiting' }
  | { readonly phase: 'failed'; readonly message: string };

/** A provided value is read only when it has the shape: anything else is no provider. */
export const isProjectsConnectAccount = (value: unknown): value is ProjectsConnectAccount =>
  typeof value === 'object' && value !== null && typeof (value as { panel?: unknown }).panel === 'function';

/**
 * `projects.insights`: what another plugin can tell about ONE project, drawn as a section on the project's own page (the
 * app-side half of the insights seam; r9 E3, PRs & CI, is the first provider). Projects offers the section and knows
 * nothing about pull requests; with no provider the page simply has no such section.
 */
export const PROJECTS_INSIGHTS_HOOK = 'projects.insights' as const;

/** What the page gives the section: the project's id (the section reads its own facts by it) and the daemon it is on. */
export interface ProjectsInsightsProps {
  readonly project: string;
  readonly daemon: string;
}

export interface ProjectsInsights {
  /** The section's heading. */
  readonly title: string;
  /** The section's body as a component (`props` in, a React node out). */
  readonly panel: (props: ProjectsInsightsProps) => unknown;
}

export const isProjectsInsights = (value: unknown): value is ProjectsInsights =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { title?: unknown }).title === 'string' &&
  typeof (value as { panel?: unknown }).panel === 'function';

/**
 * `projects.board` and `projects.runs`: the Board and Runs tabs of a project's page. Each has the shape of the insights
 * hook (a title and a panel given the project's id and daemon): Board draws the project's cards, PRs & CI its runs.
 * With no provider the page has no such tab.
 */
export const PROJECTS_BOARD_HOOK = 'projects.board' as const;
export const PROJECTS_RUNS_HOOK = 'projects.runs' as const;

/**
 * `projects.issues`, `projects.releases` and `projects.phone-news`: the Issues and Releases tabs, and the body of Settings' "News on your
 * phone" card (which events notify the phone, then the webhook). Each has the shape of the insights hook. With no provider the
 * tab, or the card's body, is not drawn.
 */
export const PROJECTS_ISSUES_HOOK = 'projects.issues' as const;
export const PROJECTS_RELEASES_HOOK = 'projects.releases' as const;
export const PROJECTS_PHONE_NEWS_HOOK = 'projects.phone-news' as const;

/** `projects.pr-count`: the number beside PRs in the tab row (open PRs of this project, from the watch; no new GitHub question). */
export const PROJECTS_PR_COUNT_HOOK = 'projects.pr-count' as const;

/**
 * `projects.overview-parts`: the parts of the Overview that read GitHub facts from the watch, drawn by PRs & CI so the Overview and the
 * panel beside a chat show the SAME parts, only narrower (no second look). Projects offers the hook and draws the rest (needs you,
 * ferrets). Every part takes the same props; `layout` is `wide` (the Overview's cards) or `narrow` (rows: the phone and the side
 * panel). No provider = the page has no such parts.
 */
export const PROJECTS_OVERVIEW_PARTS_HOOK = 'projects.overview-parts' as const;

export interface ProjectsOverviewPartProps {
  readonly project: string;
  readonly daemon: string;
  readonly layout: 'wide' | 'narrow';
  readonly onNavigate: (to: string) => void;
}

export interface ProjectsOverviewParts {
  readonly repositories: (props: ProjectsOverviewPartProps) => unknown;
  readonly openPulls: (props: ProjectsOverviewPartProps) => unknown;
  readonly latest: (props: ProjectsOverviewPartProps) => unknown;
}

export const isProjectsOverviewParts = (value: unknown): value is ProjectsOverviewParts =>
  typeof value === 'object' &&
  value !== null &&
  (['repositories', 'openPulls', 'latest'] as const).every(
    key => typeof (value as Record<string, unknown>)[key] === 'function',
  );

/** One kind of thing that needs the owner in a project, as its source counts it: how many, and where a tap goes. */
/** One thing by its name, with where a press goes: "checkout: CI fails on main", "#118 needs your Yes to merge". */
export interface ProjectNeedItem {
  readonly id: string;
  readonly words: string;
  readonly to: string;
}

export interface ProjectNeed {
  /** When the source can name each thing, it does: the strip draws one row for each and not a count. */
  readonly items?: readonly ProjectNeedItem[];
  readonly count: number;
  /** The count is a floor (the watch holds only the newest PRs of a repository): say "N+" and never an exact-looking sum. */
  readonly more?: boolean;
  /** An address in the app (the item itself when there is one, else the list that holds them). */
  readonly to: string;
}

/**
 * What one source knows right now, and it is always one of four (a failed read never looks like "nothing"):
 *  - `ready`: it read, and `need.count` is how many (zero included: a zero is a real answer);
 *  - `failed`: it could not read; `last` is what it knew before, when it knew anything;
 *  - `hidden`: it has nothing to say on this machine for this device (its plugin is off, or this device lacks the grant);
 *  - `loading`: it has not answered yet.
 */
export type ProjectNeedReading =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly need: ProjectNeed }
  | { readonly state: 'failed'; readonly last?: ProjectNeed }
  | { readonly state: 'hidden' };

/** What the page gives a source: the project, its daemon, and where to say what it knows (whenever that changes). */
export interface ProjectsNeedsSourceProps {
  readonly project: string;
  readonly daemon: string;
  readonly report: (reading: ProjectNeedReading) => void;
}

/**
 * `projects.needs-asks` (the Board's asks for the owner) and `projects.needs-checks` (red checks on this project's
 * PRs): the two things the "needs you" strip counts. A source is a component that draws nothing and calls `report`
 * whenever what it knows moves, so it can stay live from its own plugin's store. With no provider the strip leaves that
 * kind out. The strip hides only when every source it has is `ready` and zero.
 */
export const PROJECTS_NEEDS_ASKS_HOOK = 'projects.needs-asks' as const;
export const PROJECTS_NEEDS_CHECKS_HOOK = 'projects.needs-checks' as const;

export interface ProjectsNeedsSource {
  readonly source: (props: ProjectsNeedsSourceProps) => unknown;
}

export const isProjectsNeedsSource = (value: unknown): value is ProjectsNeedsSource =>
  typeof value === 'object' && value !== null && typeof (value as { source?: unknown }).source === 'function';

/**
 * `projects.ferret-pr`: the line under a ferret on the Overview ("PR #9 · checks pass"), given by PRs & CI, which reads the ferret's own PR.
 * `pr` answers `undefined` for a ferret whose branch has no PR or when it cannot be read: such a ferret has no line, nothing is guessed.
 * No provider = no line.
 */
export const PROJECTS_FERRET_PR_HOOK = 'projects.ferret-pr' as const;
export interface ProjectsFerretPr {
  readonly pr: (ferret: string) => Promise<string | undefined>;
  /** Calls `listener` when the daemon says PRs changed, so a line read earlier is read again ("checks running" does not stay for ever). Returns how to stop. */
  readonly subscribe?: (listener: () => void) => () => void;
}
export const isProjectsFerretPr = (value: unknown): value is ProjectsFerretPr =>
  typeof value === 'object' && value !== null && typeof (value as { pr?: unknown }).pr === 'function';

/** THE DECLARATION: every app hook Projects offers, with the narrowing that says a provided value has its shape. */
export const PROJECTS_APP_HOOKS = {
  [PROJECTS_CONNECT_ACCOUNT_HOOK]: isProjectsConnectAccount,
  [PROJECTS_INSIGHTS_HOOK]: isProjectsInsights,
  [PROJECTS_BOARD_HOOK]: isProjectsInsights,
  [PROJECTS_RUNS_HOOK]: isProjectsInsights,
  [PROJECTS_ISSUES_HOOK]: isProjectsInsights,
  [PROJECTS_RELEASES_HOOK]: isProjectsInsights,
  [PROJECTS_PHONE_NEWS_HOOK]: isProjectsInsights,
  [PROJECTS_PR_COUNT_HOOK]: isProjectsNeedsSource,
  [PROJECTS_OVERVIEW_PARTS_HOOK]: isProjectsOverviewParts,
  [PROJECTS_FERRET_PR_HOOK]: isProjectsFerretPr,
  [PROJECTS_NEEDS_ASKS_HOOK]: isProjectsNeedsSource,
  [PROJECTS_NEEDS_CHECKS_HOOK]: isProjectsNeedsSource,
} as const;
