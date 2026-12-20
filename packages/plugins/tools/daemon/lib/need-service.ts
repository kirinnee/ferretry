import { type ToolNeedAnswer, type ToolNeedRequest, type ToolPackage, expiryWords } from '../../contract/index.ts';
import type { InstallFiles, NeedAsks, NeedRequest, PackageFiles, ProjectDirectory } from './ports.ts';
import { projectOfFolder } from './projects.ts';
import type { UpdateOffer } from './update/updates.ts';

export interface ToolNeedServiceDeps {
  readonly projects: ProjectDirectory;
  readonly packages: Pick<PackageFiles, 'read'>;
  readonly installs: Pick<InstallFiles, 'all'>;
  /** A ferret's own work folder; `undefined` when it cannot be placed. */
  readonly workFolder: (ferret: string) => Promise<string | undefined>;
  readonly asks: NeedAsks;
  /** The newer version this project could move to, or why there is none. */
  readonly offer: (project: string, tool: string) => Promise<UpdateOffer | { readonly refused: string }>;
}

const aboutLines = (pkg: ToolPackage): readonly string[] => [
  `${pkg.title ?? pkg.name} (${pkg.name})${pkg.describe === undefined ? '' : `: ${pkg.describe}`}`,
  `flake ${pkg.flake.ref}, locked ${pkg.flake.lock}`,
  pkg.secrets.length === 0
    ? 'needs no secrets'
    : `secrets it can use: ${pkg.secrets.map(secret => secret.name).join(', ')} (named by an install, never read by the ferret)`,
  `expiry: ${expiryWords(pkg.expiry)}`,
  pkg.setup.kind === 'none'
    ? 'needs no sign-in, so it works as soon as it is installed'
    : `signs in with ${pkg.setup.kind}: it waits on the sign-in list until you sign in`,
];

const updateLines = (tool: string, offer: UpdateOffer): readonly string[] => [
  `${tool}: ${offer.from ?? 'the version it runs now'} → ${offer.version}`,
  `from NixOS/nixpkgs at ${offer.rev.slice(0, 12)}, the revision the Nix list stands for`,
  'the new program is handed the same secrets; its skill, secrets and sign-in stay as they are',
  'the version before keeps running until the new one has built, and undo goes back to it',
];

/**
 * `fy tool need` (REG-W4b-2): a ferret asks for a tool its project does not have. The ferret is known from its own credential and the
 * project from the folder it works in, never from the request. Nothing is asked unless something can be installed: a tool that is
 * not a package on this machine is refused here, in a sentence, so the owner is never asked to allow what does nothing.
 */
export class ToolNeedService {
  constructor(private readonly deps: ToolNeedServiceDeps) {}

  /** `ferret` is `undefined` for a person, who has `fy tool add` instead. */
  async need(ferret: string | undefined, request: ToolNeedRequest): Promise<ToolNeedAnswer> {
    if (ferret === undefined)
      return { refused: 'only a ferret asks for a tool this way; to install one yourself use `fy tool add`' };
    const folder = await this.deps.workFolder(ferret);
    const project = folder === undefined ? undefined : await projectOfFolder(this.deps.projects, folder);
    if (project === undefined)
      return { refused: 'this ferret works in no registered project, and tools are installed per project' };
    const found = await this.deps.packages.read(request.tool);
    if (found === undefined)
      return {
        refused: `no tool ${request.tool} is known on this machine, so nothing can be installed: the owner adds it first (\`fy tool add <package folder> --project <project> --as <name>\`). \`fy tool ls\` lists the tools added`,
      };
    const installed =
      Object.keys(this.deps.installs.all().get(project.id)?.tools[request.tool]?.installs ?? {}).length > 0;
    const asked = { project, tool: request.tool, ferret, why: request.why };
    let need: NeedRequest;
    if (request.update === true) {
      if (!installed)
        return { refused: `${request.tool} is not installed in this project: ask for it first, without --update` };
      const offer = await this.deps.offer(project.id, request.tool);
      if ('refused' in offer) return offer;
      need = { ...asked, about: updateLines(request.tool, offer), update: offer };
    } else {
      if (installed) return { installed: true, tool: request.tool, project: { id: project.id, name: project.name } };
      need = { ...asked, about: aboutLines(found.package) };
    }
    const raised = await this.deps.asks.raise(need);
    return 'refused' in raised ? raised : { ask: raised.ask, repeat: raised.repeat };
  }
}
