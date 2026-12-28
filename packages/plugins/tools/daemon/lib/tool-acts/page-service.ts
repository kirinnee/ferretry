import { isDeepStrictEqual } from 'node:util';
import type { ProjectToolsFile, ToolHeldAnswer } from '../../../contract/index.ts';
import { type Grant, live } from '../../../contract/tool-acts/grants.ts';
import { ACT_KINDS } from '../../../contract/tool-acts/kinds.ts';
import {
  ACTS_SCOPE_SENTENCE,
  choicesOf,
  type ToolActsAnswer,
  type ToolActsInstall,
  type ToolActsSetRequest,
} from '../../../contract/tool-acts/page.ts';
import { isGuardedProgram, ROW_NAMES, ROW_START, settingOf } from '../../../contract/tool-acts/rows.ts';
import { targetWords } from '../../../contract/tool-acts/choices.ts';
import type { InstallFiles, KnownProject } from '../ports.ts';
import { ToolsRefused } from '../ports.ts';

/** What the page needs of the world, as ports: the install files, the project of a name, the program of a tool and the yes that lasts. */
export interface ToolActsPageDeps {
  readonly installs: InstallFiles;
  readonly project: (reference: string | undefined) => Promise<KnownProject>;
  /** The program a tool is run as (its `bin`), `undefined` when its package is not stored. */
  readonly programOf: (tool: string) => Promise<string | undefined>;
  readonly grants: { list(): Promise<readonly Grant[]>; withdraw(id: string): Promise<boolean> };
  readonly nowMs: () => number;
  /** A ferret's name from its id, `undefined` when it is gone: a person cannot take back what they cannot tell apart. */
  readonly nameOf: (ferret: string) => Promise<string | undefined>;
}

const KIND_WORDS = { look: 'Looks', change: 'Changes' } as const;

/** "Changes on garden (prod.example:6443) · 2 times left · this ferret", from a grant: its words are the daemon's, its target is data. */
function allowedText(grant: Grant, nowMs: number, ferret?: string): string {
  const what = `${KIND_WORDS[grant.kind]} on ${targetWords(grant.target)}`;
  const left =
    grant.left !== undefined
      ? `${String(grant.left)}\u00a0${grant.left === 1 ? 'time' : 'times'}\u00a0left`
      : `${String(Math.max(1, Math.ceil(((grant.until ?? nowMs) - nowMs) / 60_000)))} min left`;
  const whom = grant.scope === 'project' ? 'this project' : `ferret ${ferret ?? 'no longer here'}`;
  return `${what} · ${left} · ${whom}`;
}

/** The Tools page's rows and the yes that lasts, for the installs whose program has them, and the one write the page makes. */
export class ToolActsPage {
  constructor(private readonly deps: ToolActsPageDeps) {}

  async rows(projectRef?: string): Promise<ToolActsAnswer> {
    const project = await this.deps.project(projectRef);
    const file = this.deps.installs.all().get(project.id);
    // Only what still counts: a yes that has run out, or is used up, is not listed whatever the file still holds.
    const grants = live(await this.deps.grants.list(), this.deps.nowMs()).filter(grant => grant.project === project.id);
    const installs: ToolActsInstall[] = [];
    for (const [tool, entry] of Object.entries(file?.tools ?? {})) {
      const program = await this.deps.programOf(tool);
      if (program === undefined || !isGuardedProgram(program)) continue;
      for (const [install, row] of Object.entries(entry.installs)) {
        installs.push({
          tool,
          install,
          program,
          rows: ACT_KINDS.map(kind => ({ kind, setting: settingOf(kind, row.acts), choices: [...choicesOf(kind)] })),
          allowed: await Promise.all(
            grants
              .filter(grant => grant.tool === tool && grant.install === install)
              .map(async grant => ({
                id: grant.id,
                text: allowedText(
                  grant,
                  this.deps.nowMs(),
                  grant.scope === 'project' ? undefined : await this.deps.nameOf(grant.scope),
                ),
              })),
          ),
        });
      }
    }
    return { installs, scope: ACTS_SCOPE_SENTENCE };
  }

  /** Sets one row. Returns `held` when the writer keeps a loosening for the owner (the tighter version stays in effect). */
  async set(request: ToolActsSetRequest): Promise<{ readonly ok: true } | ToolHeldAnswer> {
    const project = await this.deps.project(request.project);
    const program = await this.deps.programOf(request.tool);
    if (program === undefined || !isGuardedProgram(program))
      throw new ToolsRefused(
        400,
        `${request.tool} has no rows: they are for kubectl, helm, argocd, aws, gcloud, az and terraform`,
      );
    if (!choicesOf(request.kind).includes(request.setting))
      throw new ToolsRefused(400, `"${ROW_NAMES[request.kind]}" cannot be set to On`);
    // An edit of the file that waits for the owner stands first: this one is not laid over it.
    if (this.deps.installs.held(project.id))
      throw new ToolsRefused(
        409,
        `a change to ${project.name}'s tools is waiting for the owner to confirm it; confirm or discard it first`,
      );
    const etag = await this.deps.installs.etag(project.id);
    const before = this.deps.installs.all().get(project.id);
    const entry = before?.tools[request.tool];
    const install = entry?.installs[request.install];
    if (before === undefined || entry === undefined || install === undefined)
      throw new ToolsRefused(404, `${request.tool} is not installed as ${request.install} in ${project.name}`);
    const acts = { ...install.acts };
    // A row put back to its start value is not written: the file holds only what was changed.
    if (request.setting === ROW_START[request.kind]) delete acts[request.kind];
    else acts[request.kind] = request.setting;
    const { acts: _old, ...rest } = install;
    const next = Object.keys(acts).length === 0 ? rest : { ...rest, acts };
    const after: ProjectToolsFile = {
      ...before,
      tools: {
        ...before.tools,
        [request.tool]: { ...entry, installs: { ...entry.installs, [request.install]: next } },
      },
    };
    if (isDeepStrictEqual(before, after)) return { ok: true };
    const write = await this.deps.installs.write(project.id, after, etag);
    return write.kind === 'held' ? { held: true, sentence: write.sentence } : { ok: true };
  }

  async takeBack(id: string): Promise<boolean> {
    return await this.deps.grants.withdraw(id);
  }
}
