import { implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { BlockQrEncoder } from './adapters/qr.ts';
import { registryTerminal } from './adapters/terminal.ts';
import { workingDirectory } from './adapters/working-directory.ts';
import { ClientItemGateway } from './lib/item/gateway.ts';
import { ItemController } from './lib/item/controller.ts';
import { SiteController } from './lib/site/controller.ts';
import { ClientSiteGateway } from './lib/site/gateway.ts';
import { SiteFolder } from './adapters/site-folder.ts';
import { readToolSource } from './lib/registry/tool-source.ts';
import { RegistryController } from './lib/registry/controller.ts';
import { ClientRegistryGateway } from './lib/registry/gateway.ts';
import { RegistryInstallController } from './lib/registry-install/controller.ts';
import { ClientRegistryInstallGateway } from './lib/registry-install/gateway.ts';
import { PublicRegistryController } from './lib/registry-public/controller.ts';
import { ClientPublicRegistryGateway } from './lib/registry-public/gateway.ts';
import { ShareController } from './lib/registry-share/controller.ts';
import { ClientSharingGateway } from './lib/registry-share/gateway.ts';

/** The binary's name, for sentences that name a command. */
const BINARY = 'fy';
const USAGE = 2;

/** The string an option holds (its last, when repeated). */
const text = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[value.length - 1] as string | undefined;
  return undefined;
};

/** Every value a repeatable option was given, in order (today's commander `collect`). */
const list = (invocation: VerbInvocation, name: string): string[] => {
  const value = invocation.options[name];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return [...(value as readonly string[])];
  return [];
};

/** Whether a switch is on; `-y` is `--yes`, as today. */
const on = (invocation: VerbInvocation, ...names: readonly string[]): boolean =>
  names.some(name => invocation.options[name] === true || invocation.options[name] === 'true');

const defined = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

/**
 * Registries (cli half, §2.3): `fy registry …` publishes skills and MCP setups as signed registries, installs one from a
 * signed file, and shares registries with people; `fy member …` manages who joined. Each verb is today's controller
 * over the shell's guarded client. Write positionals before options.
 */
export default implementCli(manifest, {
  build: ctx => {
    const terminal = registryTerminal(ctx as never);
    const { io } = ctx;
    const registriesGateway = new ClientRegistryGateway(ctx.client);
    const registries = new RegistryController(
      registriesGateway,
      terminal.out,
      terminal.prompt,
      terminal.writer,
      terminal.interactive,
      workingDirectory(),
    );
    const publicRegistries = new PublicRegistryController(
      new ClientPublicRegistryGateway(ctx.client),
      terminal.out,
      terminal.prompt,
      terminal.interactive,
    );
    const installs = new RegistryInstallController({
      gateway: new ClientRegistryInstallGateway(ctx.client),
      files: terminal.reader,
      out: terminal.out,
      prompt: terminal.prompt,
      interactive: terminal.interactive,
      cwd: workingDirectory(),
      binaryName: BINARY,
      nowMs: () => ctx.clock?.nowMs(),
    });
    const items = new ItemController(new ClientItemGateway(ctx.client), terminal.out, BINARY);
    const sites = new SiteController({
      registries: registriesGateway,
      gateway: new ClientSiteGateway(ctx.client),
      folder: new SiteFolder(),
      writer: terminal.writer,
      out: terminal.out,
      prompt: terminal.prompt,
      interactive: terminal.interactive,
      cwd: workingDirectory(),
    });
    const sharing = new ShareController({
      sharing: new ClientSharingGateway(ctx.client),
      registries: registriesGateway,
      out: terminal.out,
      screen: terminal.screen,
      qr: new BlockQrEncoder(),
      terminal: terminal.size,
      prompt: terminal.prompt,
      interactive: terminal.interactive,
      binaryName: BINARY,
    });

    /**
     * Runs one verb: a usage mistake answers 2, a controller's own refusal is printed and answers 1, and a shell
     * refusal (the daemon's final "no", a paused plugin) carries its own exit code and goes back to the shell.
     */
    const verb =
      (needs: number, line: string, work: (args: readonly string[], invocation: VerbInvocation) => Promise<void>) =>
      async (invocation: VerbInvocation): Promise<number> => {
        if (invocation.args.length < needs) {
          io.err(`usage: ${BINARY} ${line}`);
          return USAGE;
        }
        try {
          await work(invocation.args, invocation);
        } catch (error) {
          if (error instanceof Error && typeof (error as { exitCode?: unknown }).exitCode === 'number') throw error;
          io.err(error instanceof Error ? error.message : String(error));
          return 1;
        }
        return terminal.out.exitCode;
      };
    const json = (invocation: VerbInvocation) => defined({ json: on(invocation, 'json') || undefined });
    const confirmed = (invocation: VerbInvocation) =>
      defined({ ...json(invocation), yes: on(invocation, 'yes', 'y') || undefined });

    return {
      verbs: {
        'item ls': verb(
          0,
          'item ls [--type <kind>] [--search <text>] [--list <id>] [--downloaded] [--limit <n>] [--cursor <c>] [--json]',
          async (_args, invocation) => {
            await items.list(
              defined({
                ...json(invocation),
                type: text(invocation, 'type'),
                search: text(invocation, 'search'),
                list: text(invocation, 'list'),
                downloaded: on(invocation, 'downloaded') || undefined,
                limit: text(invocation, 'limit'),
                cursor: text(invocation, 'cursor'),
              }),
            );
          },
        ),
        'item show': verb(1, 'item show <id> [--json]', async ([id], invocation) => {
          await items.show(String(id), json(invocation));
        }),
        'item get': verb(1, 'item get <id>', async ([id]) => {
          await items.get(String(id));
        }),
        'registry public': verb(
          2,
          'registry public <registry> on|off [--yes]',
          async ([registry, state], invocation) => {
            await publicRegistries.public(String(registry), String(state), confirmed(invocation));
          },
        ),
        'registry link': verb(1, 'registry link <registry>', async ([registry], invocation) => {
          await publicRegistries.link(String(registry), json(invocation));
        }),
        'registry ls': verb(0, 'registry ls [--json]', async (_args, invocation) => {
          await registries.list(json(invocation));
        }),
        'registry create': verb(1, 'registry create <name> [--description <text>]', async ([name], invocation) => {
          await registries.create(
            String(name),
            defined({ ...json(invocation), description: text(invocation, 'description') }),
          );
        }),
        'registry rename': verb(2, 'registry rename <registry> <name>', async ([registry, name], invocation) => {
          await registries.rename(String(registry), String(name), json(invocation));
        }),
        'registry describe': verb(
          2,
          'registry describe <registry> <description>',
          async ([registry, description], invocation) => {
            await registries.describe(String(registry), String(description), json(invocation));
          },
        ),
        'registry default': verb(1, 'registry default <registry>', async ([registry], invocation) => {
          await registries.makeDefault(String(registry), json(invocation));
        }),
        'registry rm': verb(1, 'registry rm <registry> [--yes]', async ([registry], invocation) => {
          await registries.remove(String(registry), confirmed(invocation));
        }),
        'registry add': verb(
          1,
          'registry add <registry> --skill <source> | --mcp <source> | --tool <source.json> | --plugin <id> | --item <item> [--summary <text>] [--yes]',
          async ([registry], invocation) => {
            await registries.add(
              String(registry),
              defined({
                ...confirmed(invocation),
                skill: text(invocation, 'skill'),
                mcp: text(invocation, 'mcp'),
                plugin: text(invocation, 'plugin'),
                tool:
                  text(invocation, 'tool') === undefined
                    ? undefined
                    : await readToolSource(terminal.reader, text(invocation, 'tool')!),
                item: text(invocation, 'item'),
                summary: text(invocation, 'summary'),
              }),
            );
          },
        ),
        'registry publish': verb(
          2,
          'registry publish <registry> <item> [--yes]',
          async ([registry, item], invocation) => {
            await registries.publish(String(registry), String(item), confirmed(invocation));
          },
        ),
        'registry versions': verb(2, 'registry versions <registry> <item>', async ([registry, item], invocation) => {
          await registries.versions(String(registry), String(item), json(invocation));
        }),
        'registry withdraw': verb(
          2,
          'registry withdraw <registry> <item> [--yes]',
          async ([registry, item], invocation) => {
            await registries.withdraw(String(registry), String(item), confirmed(invocation));
          },
        ),
        'registry site': verb(
          1,
          'registry site <registry> --namespace <ns> --out <folder> [--yes] [--json]',
          async ([registry], invocation) => {
            await sites.make(
              String(registry),
              defined({
                ...confirmed(invocation),
                namespace: text(invocation, 'namespace'),
                out: text(invocation, 'out'),
              }),
            );
          },
        ),
        'registry export': verb(
          1,
          'registry export <registry> [--item <item>]... [--out <file>] [--force] [--yes]',
          async ([registry], invocation) => {
            const items = list(invocation, 'item');
            await registries.export(
              String(registry),
              defined({
                ...confirmed(invocation),
                item: items.length === 0 ? undefined : items,
                out: text(invocation, 'out'),
                force: on(invocation, 'force') || undefined,
              }),
            );
          },
        ),
        'registry install': verb(
          1,
          'registry install <file> [--item <name>] (--project <root> --harness claude|codex | --runtime <name> --profile <name>) [--bind <placeholder=secret>]... [--unbound <placeholder>]... [--older] [--yes]',
          async ([file], invocation) => {
            await installs.install(
              String(file),
              defined({
                ...confirmed(invocation),
                item: text(invocation, 'item'),
                project: text(invocation, 'project'),
                machine: on(invocation, 'machine') || undefined,
                harness: text(invocation, 'harness'),
                runtime: text(invocation, 'runtime'),
                profile: text(invocation, 'profile'),
                bind: list(invocation, 'bind'),
                unbound: list(invocation, 'unbound'),
                older: on(invocation, 'older') || undefined,
              }),
            );
          },
        ),
        'registry installs': verb(0, 'registry installs [--json]', async (_args, invocation) => {
          await installs.installs(json(invocation));
        }),
        'registry uninstall': verb(1, 'registry uninstall <installId> [--yes]', async ([installId], invocation) => {
          await installs.uninstall(String(installId), confirmed(invocation));
        }),
        'registry share': verb(
          1,
          'registry share <registry>... (--member <name> | --to <person>) --expires 15m|1h|3h|8h|1d [--multi [--cap <count>]] [--large] [--yes]',
          async (args, invocation) => {
            await sharing.share(
              args,
              defined({
                ...confirmed(invocation),
                member: text(invocation, 'member'),
                to: text(invocation, 'to'),
                expires: text(invocation, 'expires'),
                multi: on(invocation, 'multi') || undefined,
                cap: text(invocation, 'cap'),
                large: on(invocation, 'large') || undefined,
              }),
            );
          },
        ),
        'registry shares': verb(0, 'registry shares [--json]', async (_args, invocation) => {
          await sharing.shares(json(invocation));
        }),
        'registry unshare': verb(1, 'registry unshare <share>', async ([share], invocation) => {
          await sharing.unshare(String(share), json(invocation));
        }),
        'member ls': verb(0, 'member ls [--json]', async (_args, invocation) => {
          await sharing.members(json(invocation));
        }),
        'member rename': verb(2, 'member rename <member> <name>', async ([member, name], invocation) => {
          await sharing.rename(String(member), String(name), json(invocation));
        }),
        'member revoke': verb(1, 'member revoke <member> [--yes]', async ([member], invocation) => {
          await sharing.revoke(String(member), confirmed(invocation));
        }),
        'member forget-key': verb(2, 'member forget-key <member> <key> [--yes]', async ([member, key], invocation) => {
          await sharing.forgetKey(String(member), String(key), confirmed(invocation));
        }),
        'member take': verb(2, 'member take <member> <registry> [--yes]', async ([member, registry], invocation) => {
          await sharing.take(String(member), String(registry), confirmed(invocation));
        }),
      },
    };
  },
});
