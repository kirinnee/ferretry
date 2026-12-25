import type { OwnerReach } from '@ferretry/core-asks/contract/v2';
import { ownerReachRefusal } from '@ferretry/core-vault/contract';
import {
  expiryWords,
  installLines,
  revisionOf,
  type ToolApproval,
  type ToolNeedAnswer,
  type ToolNeedRequest,
  type ToolPackage,
  updateLines,
} from '../../contract/index.ts';
import type { InstallFiles, NeedAsks, NeedRequest, PackageFiles, ProjectDirectory } from './ports.ts';
import type { ProjectOfFolder } from './projects.ts';
import { installApproval } from './need-install.ts';

export interface ToolNeedServiceDeps {
  readonly projects: ProjectDirectory;
  /** The project a work folder is in (Projects' one resolver). */
  readonly projectOf: ProjectOfFolder;
  readonly packages: Pick<PackageFiles, 'read' | 'skill'>;
  readonly installs: Pick<InstallFiles, 'all'>;
  /** A ferret's own work folder; `undefined` when it cannot be placed. */
  readonly workFolder: (ferret: string) => Promise<string | undefined>;
  /** A ferret's name, for the words of the ask; `undefined` when it has none. */
  readonly nameOf?: (ferret: string) => Promise<string | undefined>;
  readonly asks: NeedAsks;
  /**
   * May this ferret reach the owner ITSELF (Asks' one rule)? A tool wish is a ferret's own ask: a ferret that works by itself is refused
   * with its lead's command and the words to say. Required, so no wiring can leave the door open; `undefined` (no answer) refuses too.
   */
  readonly ownerReach: (ferret: string) => Promise<OwnerReach | undefined>;
  /** Ferretry's own item for a ferret with nobody above it (`AsksApiV2.passToOwner`): the ask in words, never a value. */
  readonly passToOwner?: (ferret: string, question: string) => Promise<unknown>;
  /** The newer version this project could move to, or why there is none. */
  readonly offer: (project: string, tool: string) => Promise<ToolApproval | { readonly refused: string }>;
}

const aboutLines = (pkg: ToolPackage): readonly string[] => [
  `${pkg.title ?? pkg.name} (${pkg.name})${pkg.describe === undefined ? '' : `: ${pkg.describe}`}`,
  `expiry: ${expiryWords(pkg.expiry)}`,
  pkg.setup.kind === 'none'
    ? 'needs no sign-in, so it works as soon as it is installed'
    : `signs in with ${pkg.setup.kind}: it waits on the sign-in list until you sign in`,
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
    const project = folder === undefined ? undefined : await this.deps.projectOf(folder);
    if (project === undefined)
      return { refused: 'this ferret works in no registered project, and tools are installed per project' };
    const entry = this.deps.installs.all().get(project.id)?.tools[request.tool];
    const found = await this.deps.packages.read(request.tool, entry?.packageRevision);
    if (found === undefined)
      return {
        refused: `no tool ${request.tool} is known on this machine, so nothing can be installed: the owner adds it first (\`fy tool add <package folder> --project <project> --as <name>\`). \`fy tool ls\` lists the tools added`,
      };
    const installed =
      Object.keys(this.deps.installs.all().get(project.id)?.tools[request.tool]?.installs ?? {}).length > 0;
    // A tool that is installed already asks nobody: say so, whoever asks. Only a request that would put a card on the owner's list is a door.
    if (request.update !== true && installed)
      return { installed: true, tool: request.tool, project: { id: project.id, name: project.name } };
    const refusal = await ownerReachRefusal(
      await this.deps.ownerReach(ferret).catch(() => undefined),
      {
        lead: `I need the owner to allow the tool ${request.tool}${request.update === true ? ' to be updated' : ''}: ${request.why}`,
      },
      async question => await this.deps.passToOwner?.(ferret, question),
    );
    if (refusal !== undefined) return { refused: refusal };
    const ferretName = await this.deps.nameOf?.(ferret).catch((): undefined => undefined);
    const asked = { project, tool: request.tool, ferret, ferretName, why: request.why };
    let need: NeedRequest;
    if (request.update === true) {
      if (!installed)
        return { refused: `${request.tool} is not installed in this project: ask for it first, without --update` };
      const offer = await this.deps.offer(project.id, request.tool);
      if ('refused' in offer) return offer;
      const rev = revisionOf(offer.to.ref);
      if (rev === undefined) return { refused: 'the newer version names no revision, so nothing can be asked' };
      need = { ...asked, about: updateLines(request.tool, offer), update: { rev, approval: offer } };
    } else {
      if (installed) return { installed: true, tool: request.tool, project: { id: project.id, name: project.name } };
      need = {
        ...asked,
        about: [...installLines(found.package), ...aboutLines(found.package)],
        install: installApproval(found.package, await this.deps.packages.skill(request.tool, entry?.packageRevision)),
      };
    }
    const raised = await this.deps.asks.raise(need);
    return 'refused' in raised ? raised : { ask: raised.ask, repeat: raised.repeat };
  }
}
