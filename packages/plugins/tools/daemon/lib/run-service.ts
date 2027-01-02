import type { SpawnOptions } from '@ferretry/kernel/contract';
import {
  binOf,
  type ToolCommand,
  type ToolCommandResult,
  type ToolRunAnswer,
  type ToolRunRequest,
  type ToolPackage,
} from '../../contract/index.ts';
import type { InstallFiles, PackageFiles, ProjectDirectory } from './ports.ts';
import type { ProjectOfFolder } from './projects.ts';

export interface ToolRunServiceDeps {
  readonly projects: ProjectDirectory;
  /** The project a work folder is in (Projects' one resolver). */
  readonly projectOf: ProjectOfFolder;
  readonly packages: Pick<PackageFiles, 'read'>;
  readonly installs?: Pick<InstallFiles, 'all'>;
  /** A ferret's own work folder; `undefined` when it cannot be placed. */
  readonly workFolder: (ferret: string) => Promise<string | undefined>;
  /** `cwd` as a folder the kernel will start a child in, held inside the ferret's own work folder; `undefined` when it is not one. */
  readonly fence: (ferret: string, workFolder: string, cwd: string) => SpawnOptions['cwd'] | undefined;
  /** The shared piece: {@link import('./run-command.ts').runToolCommand}. */
  readonly run: (command: ToolCommand, expectedPackage?: ToolPackage, terminal?: string) => Promise<ToolCommandResult>;
}

/** Who is calling: a ferret (on its own credential), or a person or a terminal, which may be in a ferret's hand. */
export interface ToolRunCaller {
  readonly ferret?: string;
  /** The name of the terminal it was typed in, where no ferret is known: for the starts in the command, and for nothing else. */
  readonly terminal?: string;
}

const plain = (path: string): string => (path.length > 1 ? path.replace(/\/+$/u, '') : path);
const inside = (root: string, folder: string): boolean =>
  root === '/' || folder === root || folder.startsWith(`${root}/`);
const clean = (path: string): boolean => !path.split('/').some(part => part === '..' || part === '.');

/**
 * `fy tool run` (REG-W4b): which project, which install, then the shared run. The project comes from the folder the caller works
 * in, and for a ferret only from its OWN work folder, so a ferret cannot use a neighbouring project's tools by naming its path.
 * A person's run starts in the daemon's folder, not theirs (a declared gap): a folder is only ever fenced for a ferret.
 */
export class ToolRunService {
  /** The requests running now, by caller and request id: a resend of one that is still running is refused, never run a second time. */
  readonly #running = new Set<string>();

  constructor(private readonly deps: ToolRunServiceDeps) {}

  /** `requestId` is the caller's own `x-fy-request-id`, when it sent one. */
  async run(caller: ToolRunCaller, request: ToolRunRequest, requestId?: string): Promise<ToolRunAnswer> {
    if (requestId === undefined) return await this.#run(caller, request);
    const key = `${caller.ferret ?? ''}\0${requestId}`;
    if (this.#running.has(key))
      return { refused: 'this run is already going: wait for it to finish, and do not send it again' };
    this.#running.add(key);
    try {
      return await this.#run(caller, request);
    } finally {
      this.#running.delete(key);
    }
  }

  async #run(caller: ToolRunCaller, request: ToolRunRequest): Promise<ToolRunAnswer> {
    const cwd = plain(request.cwd);
    if (!clean(cwd)) return { refused: 'the folder must be a plain absolute path' };
    let folder = cwd;
    let fenced: SpawnOptions['cwd'];
    if (caller.ferret !== undefined) {
      const own = await this.deps.workFolder(caller.ferret);
      if (own === undefined || !inside(plain(own), cwd))
        return { refused: 'a tool runs only for the folder this ferret works in' };
      folder = plain(own);
      fenced = this.deps.fence(caller.ferret, folder, cwd);
      if (fenced === undefined) return { refused: 'this folder cannot be used to run a tool in' };
    }
    const project = await this.deps.projectOf(folder);
    if (project === undefined)
      return { refused: 'this folder is in no registered project, and tools are installed per project' };
    const entry = this.deps.installs?.all().get(project.id)?.tools[request.tool];
    const found = await this.deps.packages.read(request.tool, entry?.packageRevision);
    if (found === undefined)
      return { refused: `no tool ${request.tool} has been added; \`fy tool ls\` lists the tools added` };
    const answer = await this.deps.run(
      {
        project: project.id,
        tool: request.tool,
        ...(request.install === undefined ? {} : { install: request.install }),
        argv: [binOf(found.package), ...request.argv],
        ...(fenced === undefined ? {} : { cwd: fenced }),
        ...(caller.ferret === undefined ? {} : { ferret: caller.ferret }),
      },
      found.package,
      caller.terminal,
    );
    if (!answer.ran) return { refused: answer.refused.slice(0, 1000) };
    return {
      exitCode: answer.exitCode,
      stdout: answer.stdout,
      stderr: answer.stderr,
      ...(answer.truncated ? { truncated: true } : {}),
    };
  }
}
