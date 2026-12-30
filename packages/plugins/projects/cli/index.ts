import { implementCli, type VerbHandler, type VerbInvocation } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { ClientLinkGateway, ClientProjectGateway } from './lib/gateway.ts';
import { ProjectLinker } from './lib/project-links.ts';
import { ProjectController, ProjectInputError } from './lib/project-controller.ts';

/** The binary name the help texts quote; the shell single-sources it (`packages/cli/package.json` `bin`). */
const BINARY = 'fy';

const text = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? (value[value.length - 1] as string | undefined) : undefined;
};

/** Every value of a repeatable flag, in the order typed. */
const many = (invocation: VerbInvocation, name: string): readonly string[] => {
  const value = invocation.options[name];
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
};

const on = (invocation: VerbInvocation, name: string): boolean => {
  const value = invocation.options[name];
  return value === true || value === 'true';
};

/** What the shell may add to the context beyond `client` and `io`: the directory `fy project add .` means. */
interface ShellExtras {
  readonly cwd?: string;
}

/**
 * Projects' CLI half: `fy project add|list|move|archive|unarchive|remove`. Registering sends an absolute path, resolved against the caller's
 * directory (the context's `cwd` when the shell supplies one, else this process's own).
 */
export default implementCli(manifest, {
  build: context => {
    const { client, io } = context;
    const cwd = (context as ShellExtras).cwd ?? process.cwd();
    const controller = new ProjectController(
      new ClientProjectGateway(client),
      { success: message => io.out(`${message}\n`) },
      cwd,
      BINARY,
    );
    // Inside a ferret's own pane a change of links is an ask; at the machine it is done at once.
    const linker = new ProjectLinker(
      new ClientLinkGateway(client),
      text => io.out(`${text}\n`),
      (context.env?.['FY_SESSION_ID'] ?? '').trim() !== '',
      BINARY,
    );
    const guarded =
      (work: (invocation: VerbInvocation) => Promise<void>): VerbHandler =>
      async invocation => {
        try {
          await work(invocation);
          return 0;
        } catch (error) {
          if (error instanceof ProjectInputError) {
            io.err(`${error.message}\n`);
            return 1;
          }
          throw error;
        }
      };
    return {
      verbs: {
        'project add': guarded(async invocation => {
          await controller.add(invocation.args[0] ?? '', {
            name: text(invocation, 'name'),
            json: on(invocation, 'json'),
            bringBack: on(invocation, 'bring-back'),
            fresh: on(invocation, 'fresh'),
          });
        }),
        'project archive': guarded(async invocation => {
          await controller.archive(invocation.args[0] ?? '', true, { json: on(invocation, 'json') });
        }),
        'project unarchive': guarded(async invocation => {
          await controller.archive(invocation.args[0] ?? '', false, { json: on(invocation, 'json') });
        }),
        'project show': guarded(async invocation => {
          const found = await controller.find(invocation.args[0] ?? '');
          const links = await linker.linksOf(found);
          if (on(invocation, 'json')) io.out(`${JSON.stringify({ ...found, links }, null, 2)}\n`);
          else {
            await controller.show(invocation.args[0] ?? '', {});
            for (const line of linker.linesOf(links)) io.out(`${line}\n`);
          }
        }),
        'project link': guarded(async invocation => {
          await linker.link(await controller.find(invocation.args[0] ?? ''), {
            runtime: text(invocation, 'runtime'),
            git: many(invocation, 'git'),
            why: text(invocation, 'why'),
            json: on(invocation, 'json'),
          });
        }),
        'project list': guarded(async invocation => {
          await controller.list({ json: on(invocation, 'json') });
        }),
        'project move': guarded(async invocation => {
          await controller.move(invocation.args[0] ?? '', invocation.args[1] ?? '', {
            json: on(invocation, 'json'),
            confirmHome: on(invocation, 'confirm-home'),
            confirmDifferent: on(invocation, 'confirm-different'),
          });
        }),
        'project remove': guarded(async invocation => {
          await controller.remove(invocation.args[0] ?? '', {
            json: on(invocation, 'json'),
            removeWorktrees: on(invocation, 'remove-worktrees'),
            keepWorktrees: on(invocation, 'keep-worktrees'),
            acceptUnpushed: many(invocation, 'accept-unpushed'),
            acceptDirty: many(invocation, 'accept-dirty'),
          });
        }),
      },
    };
  },
});
