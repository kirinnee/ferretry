import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { type AskSourceV2, OwnerQuestions, TOOL_QUESTION_KEY } from '@ferretry/core-asks/contract/v2';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { ProjectToolsFile } from '../../../contract/install.ts';
import type { ToolCommand, ToolCommandResult } from '../../../contract/run.ts';
import { TOOL_KIND, ToolAsk } from './ask.ts';
import { ToolAskBook } from './ask-book.ts';
import { type CheckedRun, type FileFact, ToolActsCheck } from './check.ts';
import { createHash } from 'node:crypto';
import { binOf } from '../../../contract/package.ts';
import type { InstallFiles, PackageFiles, ProjectDirectory } from '../ports.ts';
import { resolveProject } from '../projects.ts';
import { GrantStore } from './grant-store.ts';
import { ToolActsNotice } from './notice.ts';
import { ToolActsPage } from './page-service.ts';
import { isGuardedProgram } from '../../../contract/tool-acts/rows.ts';

export interface ToolActsWiringPorts {
  readonly kernel: Pick<KernelPorts, 'state' | 'clock' | 'roots' | 'redaction' | 'log'>;
  readonly asks: () => AsksApiV2 | undefined;
  readonly installs: () => ReadonlyMap<string, ProjectToolsFile>;
  /** The install files (for the page's one write) and the projects and packages the page names them by. */
  readonly files: InstallFiles;
  readonly projects: ProjectDirectory;
  readonly packages: Pick<PackageFiles, 'read'>;
  readonly runCommand: (command: ToolCommand) => Promise<ToolCommandResult>;
  /** Tools' own view of Ferrets: where a ferret works, and what it is called. */
  readonly ferrets: {
    readonly workFolder: (ferret: FerretId) => Promise<{ readonly folder: string } | undefined>;
    readonly get: (ferret: FerretId) => Promise<{ readonly name?: string | undefined } | undefined>;
  };
}

/** A file named in a command is shown whole up to this size; more is "not shown", and its yes is for once only. */
const FILE_BYTES = 64 * 1024;
/** How many files are shown whole in one question (the rest stand as "not shown"). */
const FILES_SHOWN = 3;
/** How long a command waits on the person's answer before it says "still waiting" (the ferret runs it again). */
const WAIT_MS = 90_000;
const WHERE = 'jsonpath={.clusters[0].cluster.server}{"\\t"}{.contexts[0].context.namespace}';

/** The folder a relative name stands in, `undefined` when it is not inside the ferret's own work folder. */
const insideFolder = (folder: string, cwd: string | undefined, name: string): string | undefined => {
  // An address, standard input and any `..` (a link in front of it would open another folder than the text says) are not read.
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(name) || name === '-' || name.split('/').includes('..')) return undefined;
  const parts: string[] = [];
  for (const part of (name.startsWith('/') ? name : `${cwd ?? folder}/${name}`).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  const path = `/${parts.join('/')}`;
  return path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : undefined;
};

/**
 * THE CHECK of a ferret's command, wired: the settings of the install, where it acts (read with the install's OWN login by a run no ferret
 * asked for, `quiet`), the files it names (read from the ferret's own work folder), the yes that lasts, and the question on the agenda.
 * Asks takes ONE answer check per plugin and Tools already has one, so the questions' check is held here and handed the answers of its own
 * questions by the one source the plugin registers (`source`).
 */
export function toolActsWiring({ kernel, ...ports }: ToolActsWiringPorts, other: Required<Pick<AskSourceV2, 'apply'>>) {
  const nowMs = (): number => kernel.clock.nowMs();
  let held: AskSourceV2 | undefined;
  // ONE object per agenda: the questions note which agenda they are attached to, so a new object each time would scan it again at every ask.
  let wrapped: { readonly real: AsksApiV2; readonly api: AsksApiV2 } | undefined;
  const asks = (): AsksApiV2 | undefined => {
    const real = ports.asks();
    if (real === undefined) return undefined;
    if (wrapped?.real !== real)
      wrapped = {
        real,
        // A view, not a copy: a spread would drop the methods of an API that is a class, and a method of one must run on the object itself.
        api: new Proxy(real, {
          get: (target, name) => {
            if (name === 'registerSource')
              return (source: AskSourceV2): void => {
                held = source;
              };
            const member: unknown = Reflect.get(target, name, target);
            return typeof member === 'function' ? member.bind(target) : member;
          },
        }),
      };
    return wrapped.api;
  };
  const questions = new OwnerQuestions(
    {
      asks,
      nowMs,
      sleep: ms => new Promise<void>(done => kernel.clock.after(milliseconds(ms), done)),
      after: (ms, fn) => void kernel.clock.after(milliseconds(ms), fn),
    },
    [TOOL_KIND],
  );
  const closeAsk = async (ask: string): Promise<void> => {
    const api = ports.asks();
    const row = await api?.show(ask as never);
    if (row?.state === 'open')
      await api?.close(row.id, { reason: 'superseded' }, { requestId: `tool-ask-superseded:${row.id}` });
  };
  const asking = new ToolAsk({
    questions,
    book: new ToolAskBook(kernel.state, nowMs, closeAsk),
    asks: ports.asks,
    nameOf: async ferret => (await ports.ferrets.get(ferret as FerretId))?.name,
    projectNameOf: async project => (await resolveProject(ports.projects, project).catch(() => undefined))?.name,
    midnight: ms => {
      const day = new Date(ms);
      day.setHours(24, 0, 0, 0);
      return day.getTime();
    },
    nowMs,
    waitMs: WAIT_MS,
    mask: async text =>
      await kernel.redaction.read(scope => (scope.textAsync === undefined ? scope.text(text) : scope.textAsync(text))),
  });
  const files = async (run: CheckedRun, names: readonly string[]): Promise<readonly FileFact[]> => {
    const folder = (await ports.ferrets.workFolder(run.ferret as FerretId))?.folder;
    const out: FileFact[] = [];
    for (const name of names) {
      const relative = folder === undefined ? undefined : insideFolder(folder, run.cwd, name);
      if (relative === undefined || out.filter(file => file.bound).length >= FILES_SHOWN || folder === undefined) {
        out.push({ name, bound: false });
        continue;
      }
      try {
        const work = kernel.roots.root('work', { ferret: run.ferret as FerretId });
        const at = work.resolve(relative);
        if (!at.ok) throw new Error('outside');
        const text = await work.readText(at.value, FILE_BYTES);
        out.push({ name, bound: true, text, size: text.length });
      } catch {
        out.push({ name, bound: false });
      }
    }
    return out;
  };
  const grants = new GrantStore(kernel.state, nowMs);
  const page = new ToolActsPage({
    installs: ports.files,
    project: async reference => await resolveProject(ports.projects, reference ?? ''),
    programOf: async tool => {
      const kept = await ports.packages.read(tool);
      return kept === undefined ? undefined : binOf(kept.package);
    },
    grants,
    nowMs,
    nameOf: async ferret => (await ports.ferrets.get(ferret as FerretId))?.name,
  });
  const check = new ToolActsCheck({
    settings: run => ports.installs().get(run.project)?.tools[run.tool]?.installs[run.install]?.acts,
    login: run => loginOf(run.project, run.tool, run.install),
    present: run => ports.installs().get(run.project)?.tools[run.tool]?.installs[run.install] !== undefined,
    kubectlWhere: async run => {
      const read = await ports.runCommand({
        project: run.project,
        tool: run.tool,
        install: run.install,
        argv: ['kubectl', 'config', 'view', '--minify', '-o', WHERE],
        quiet: true,
        timeoutMs: 15_000,
      });
      if (!read.ran || read.exitCode !== 0) return undefined;
      const [cluster, namespace] = read.stdout.trim().split('\t');
      return cluster === undefined || cluster === '' ? undefined : { cluster, ...(namespace ? { namespace } : {}) };
    },
    grants: { take: call => grants.take(call), add: grant => grants.add(grant) },
    files,
    ask: question => asking.ask(question),
    nowMs,
    newId: () => crypto.randomUUID(),
  });
  // A yes lasts for the install it was given for, with the login it had: another install of the same name, or the same one with other
  // secret pointers, starts with none. Swept at boot (installs taken off while the daemon was down) and at every change of the files.
  const loginOf = (project: string, tool: string, install: string): string | undefined => {
    const row = ports.installs().get(project)?.tools[tool]?.installs[install];
    // Where its secrets point and when it was last signed in: a swapped pointer, a new sign-in or a new install all read differently.
    return row === undefined
      ? undefined
      : createHash('sha256')
          .update(JSON.stringify([row.secrets, row.signedInAt ?? null, row.addedAt]))
          .digest('hex');
  };
  // Housekeeping only: a yes of another login never covers a command (it is bound to the fingerprint), so what lingers is harmless, and the
  // sweep runs on a CHANGE of the files, never at start, when the files may not be read yet and every yes would look orphaned.
  // ONE notice per project, once, the first time it holds a tool with a login; the rules apply at once and nothing waits for it.
  const notice = new ToolActsNotice({
    state: kernel.state,
    asks: ports.asks,
    installs: ports.installs,
    guardedProgram: async tool => {
      const kept = await ports.packages.read(tool);
      const program = kept === undefined ? undefined : binOf(kept.package);
      return program !== undefined && isGuardedProgram(program) ? program : undefined;
    },
    projectName: async project => (await ports.projects())?.find(known => known.id === project)?.name,
    warn: line => kernel.log.warn(line),
  });
  ports.files.onChange(() => {
    void notice.pass();
    void grants
      .sweep(grant => loginOf(grant.project, grant.tool, grant.install) === grant.login)
      .catch(() => kernel.log.warn('Tools: could not end the yes of an install that was taken off'));
  });
  // A question open before a restart is answered by a press that must find its check: attach as soon as the agenda is there.
  const attach = (left = 60): void => {
    void questions.attach().then(joined => {
      if (joined) void notice.pass();
      if (!joined && left > 0) kernel.clock.after(milliseconds(1_000), () => attach(left - 1));
    });
  };
  return {
    check,
    /** The page: the rows of a tool with a login and the yes that lasts. */
    page,
    /** Joins the questions to the agenda (the deadline timers and the open questions found again), as soon as it stands. */
    attach: () => attach(),
    /** The one answer check of the plugin: an answer to a question of ours goes to the questions, any other to the one it had. */
    source: {
      apply: async answer => {
        const row = await ports.asks()?.show(answer.ask);
        if (row?.raiseKey?.startsWith(TOOL_QUESTION_KEY) === true && held !== undefined)
          return (await held.apply?.(answer)) ?? 'applied';
        return await other.apply(answer);
      },
    } satisfies AskSourceV2,
  };
}
