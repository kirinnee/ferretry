import { z } from 'zod';
import type { PluginClient, TerminalIo, VerbHandler, VerbInvocation } from '@ferretry/kernel/manifest';
import {
  approvalMark,
  CHANGED_SINCE,
  revisionOf,
  type ToolApproval,
  ToolApprovalSchema,
  SECRET_NAME,
  SecretNameSchema,
  isToolHeld,
  MAX_RUN_MS,
  ToolAddAnswerSchema,
  type ToolAddRequest,
  ToolHeldAnswerSchema,
  ToolListAnswerSchema,
  ToolNeedAnswerSchema,
  InstallNameSchema,
  ToolNameSchema,
  ToolRemoveAnswerSchema,
  ToolRunAnswerSchema,
  ToolSearchAnswerSchema,
  SEARCH_LIMIT_MAX,
  ToolShowAnswerSchema,
  ToolPackageFilesSchema,
  ToolUseAnswerSchema,
  ToolMovedAnswerSchema,
  ToolUpdatesAnswerSchema,
} from '../../contract/index.ts';
import { type PackageFolder, readPackageFolder } from './package-folder.ts';
import {
  renderAdd,
  renderHeld,
  renderNeed,
  renderList,
  renderRemove,
  renderSearch,
  renderShow,
  renderUndo,
  renderUpdated,
  renderUpdates,
  renderUse,
} from './render.ts';

/** An answer that may be the writer's "held for the owner" instead of the act's own. */
const orHeld = <T extends z.ZodType>(schema: T) => z.union([ToolHeldAnswerSchema, schema]);

const OK = 0;
const FAILED = 1;
const USAGE = 2;
/** The tool was ended by a signal (its time ran out): the code a shell reports for a timeout. */
const TIMED_OUT = 124;
/** An update or a request for one fetches a revision of nixpkgs first: under the listener's 255 s idle limit. */
const FETCH_REQUEST_MS = 240_000;
/** How long `fy tool run` waits: a run never builds (that is done ahead, in the background) and lasts at most {@link MAX_RUN_MS}; the daemon's listener resets a request idle for 255 s. */
const RUN_REQUEST_MS = MAX_RUN_MS + 10_000;
type ToolVerb =
  | 'tool search'
  | 'tool need'
  | 'tool add'
  | 'tool ls'
  | 'tool show'
  | 'tool rm'
  | 'tool use'
  | 'tool update'
  | 'tool undo'
  | 'tool run';

/**
 * `<tool>[:<install>] -- <args>`: the words as typed. Everything after the first `--` is the tool's, byte for byte (a word that
 * looks like `--project` too); without one, the words after the first are. `undefined` when the name is not usable.
 */
export function runWords(
  words: readonly string[],
): { readonly tool: string; readonly install?: string; readonly argv: readonly string[] } | undefined {
  const outer = words.indexOf('--');
  const head = outer < 0 ? words : words.slice(0, outer);
  const [named, ...rest] = head;
  if (named === undefined || (outer >= 0 && rest.length > 0)) return undefined;
  const [tool, install, ...extra] = named.split(':');
  if (extra.length > 0 || !ToolNameSchema.safeParse(tool).success) return undefined;
  if (install !== undefined && !InstallNameSchema.safeParse(install).success) return undefined;
  return {
    tool: tool as string,
    ...(install === undefined ? {} : { install }),
    argv: outer < 0 ? rest : words.slice(outer + 1),
  };
}

const textOf = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? (value[value.length - 1] as string | undefined) : undefined;
};
const listOf = (invocation: VerbInvocation, name: string): readonly string[] => {
  const value = invocation.options[name];
  return typeof value === 'string' ? [value] : Array.isArray(value) ? [...(value as readonly string[])] : [];
};
const has = (invocation: VerbInvocation, name: string): boolean => invocation.options[name] === true;

/**
 * `--secret SLOT=NAME` words as a map from slot to the NAME of a secret in the store. The part after `=` is only ever a name:
 * a word that is not one is refused WITHOUT being printed, because the likeliest mistake is typing the value itself.
 */
export function secretMap(words: readonly string[]): Record<string, string> | string {
  const map: Record<string, string> = {};
  for (const word of words) {
    const at = word.indexOf('=');
    const slot = at < 0 ? word : word.slice(0, at);
    const name = at < 0 ? '' : word.slice(at + 1);
    if (!SecretNameSchema.safeParse(slot).success)
      return '--secret takes SLOT=NAME, where SLOT is one of the tool’s secret names';
    if (!SECRET_NAME.test(name))
      return `--secret ${slot}=… takes the NAME of a secret in the store (like MY_TOKEN), never its value; set the value with \`fy secret set NAME\``;
    map[slot] = name;
  }
  return map;
}

/** `fy tool …`: the package, the installs and the default one. The daemon decides everything; a refusal is its own sentence, printed by the shell. */
export function buildToolVerbs(
  client: PluginClient,
  io: TerminalIo,
  disk: PackageFolder,
  cwd: () => string | undefined,
): Record<ToolVerb, VerbHandler> {
  const usage = (message: string): number => {
    io.err(`${message}\n`);
    return USAGE;
  };
  const print = (invocation: VerbInvocation, answer: unknown, text: string): number => {
    io.out(has(invocation, 'json') ? `${JSON.stringify(answer)}\n` : text);
    return OK;
  };
  const project = (invocation: VerbInvocation) => {
    const named = textOf(invocation, 'project');
    return named === undefined ? {} : { project: named };
  };
  const asks = (invocation: VerbInvocation) => {
    const named = textOf(invocation, 'project');
    return named === undefined ? {} : { query: { project: named } };
  };

  return {
    'tool add': async invocation => {
      const source = invocation.args[0];
      const into = textOf(invocation, 'project');
      const as = textOf(invocation, 'as');
      if (source === undefined || source === '') return usage('name a package folder, or a tool already added');
      if (into === undefined) return usage('name the project: --project <name>');
      if (as === undefined) return usage('name this install: --as <name>');
      const secrets = secretMap(listOf(invocation, 'secret'));
      if (typeof secrets === 'string') return usage(secrets);
      const common = {
        project: into,
        as,
        ...(Object.keys(secrets).length === 0 ? {} : { secrets }),
        ...(has(invocation, 'skip-sign-in') ? { skipSignIn: true } : {}),
      };
      let request: ToolAddRequest;
      if (await disk.isFolder(source)) {
        const read = await readPackageFolder(disk, source);
        if (!read.ok) return usage(read.sentence);
        request = { ...common, package: { manifest: read.manifest, skill: [...read.skill] } };
      } else if (ToolNameSchema.safeParse(source).success) request = { ...common, tool: source };
      else
        return usage(
          `${source} is neither a folder nor a tool name. A flake address alone carries no skill, secrets or expiry: give the package folder whose tool.yaml names the flake`,
        );
      const answer = orHeld(ToolAddAnswerSchema).parse(await client.call('POST /v1/tools/installs', { body: request }));
      return print(invocation, answer, isToolHeld(answer) ? renderHeld(answer) : renderAdd(answer));
    },
    // The daemon alone decides (project, install, secrets, whether the program may run); nothing here can widen it. stdin is not
    // sent: a tool that reads standard input gets none (a declared gap).
    'tool run': async invocation => {
      const typed = runWords(invocation.words ?? invocation.args);
      if (typed === undefined)
        return usage('name the tool, then -- and its arguments: fy tool run <tool>[:<install>] -- <args>');
      const folder = cwd();
      if (folder === undefined || !folder.startsWith('/')) {
        io.err("Ferretry could not tell which folder you are in, so it cannot choose the project's install.\n");
        return FAILED;
      }
      const answer = ToolRunAnswerSchema.parse(
        await client.call('POST /v1/tools/run', {
          body: { ...typed, cwd: folder },
          // A run has effects: the daemon refuses a resend of this id while the run is still going, instead of running the tool twice.
          headers: { 'x-fy-request-id': crypto.randomUUID() },
          timeoutMs: RUN_REQUEST_MS,
        }),
      );
      if ('refused' in answer) {
        io.err(`${answer.refused}\n`);
        return FAILED;
      }
      if (answer.stdout !== '') io.out(answer.stdout);
      if (answer.stderr !== '') io.err(answer.stderr);
      if (answer.truncated === true) io.err('(Ferretry cut this output: it was longer than it keeps.)\n');
      return answer.exitCode ?? TIMED_OUT;
    },
    // A ferret's ask: the daemon knows the ferret and its project; a refusal is a sentence to print, and nothing is installed until the owner allows it.
    'tool need': async invocation => {
      const tool = invocation.args[0];
      const why = textOf(invocation, 'why');
      if (tool === undefined || tool === '') return usage('name the tool: fy tool need <tool> --why "<reason>"');
      if (why === undefined || why.trim() === '') return usage('say why in one line: --why "<reason>"');
      const answer = ToolNeedAnswerSchema.parse(
        await client.call(
          'POST /v1/tools/need',
          has(invocation, 'update')
            ? { body: { tool, why, update: true }, timeoutMs: FETCH_REQUEST_MS }
            : { body: { tool, why } },
        ),
      );
      if ('refused' in answer) {
        io.err(`${answer.refused}\n`);
        return FAILED;
      }
      return print(invocation, answer, renderNeed(answer));
    },
    'tool search': async invocation => {
      const q = invocation.args.join(' ').trim();
      if (q === '') return usage('say what to look for: fy tool search <words>');
      const limitText = textOf(invocation, 'limit');
      const limit = limitText === undefined ? undefined : Number(limitText);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_LIMIT_MAX))
        return usage(`--limit is a whole number from 1 to ${String(SEARCH_LIMIT_MAX)}`);
      const system = textOf(invocation, 'system');
      const answer = ToolSearchAnswerSchema.parse(
        await client.call('GET /v1/tools/search', {
          query: {
            q,
            ...(limit === undefined ? {} : { limit: String(limit) }),
            ...(system === undefined ? {} : { system }),
          },
        }),
      );
      if ('unavailable' in answer) {
        io.err(`${answer.unavailable}\n`);
        return FAILED;
      }
      return print(invocation, answer, renderSearch(answer));
    },
    'tool ls': async invocation => {
      const answer = ToolListAnswerSchema.parse(await client.call('GET /v1/tools', asks(invocation)));
      return print(invocation, answer, renderList(answer));
    },
    'tool show': async invocation => {
      const tool = invocation.args[0];
      if (tool === undefined || tool === '') return usage('name the tool: fy tool show <tool>');
      if (invocation.options['files'] === true || invocation.options['files'] === 'true') {
        const files = ToolPackageFilesSchema.parse(
          await client.call('GET /v1/tools/:tool/package', { params: { tool }, ...asks(invocation) }),
        );
        io.out(`${JSON.stringify(files, null, 2)}\n`);
        return OK;
      }
      const answer = ToolShowAnswerSchema.parse(
        await client.call('GET /v1/tools/:tool', { params: { tool }, ...asks(invocation) }),
      );
      return print(invocation, answer, renderShow(answer));
    },
    'tool rm': async invocation => {
      const [tool, install] = invocation.args;
      if (tool === undefined || install === undefined)
        return usage('name the tool and the install: fy tool rm <tool> <install>');
      const answer = orHeld(ToolRemoveAnswerSchema).parse(
        await client.call('DELETE /v1/tools/installs/:tool/:install', {
          params: { tool, install },
          ...asks(invocation),
        }),
      );
      return print(invocation, answer, isToolHeld(answer) ? renderHeld(answer) : renderRemove(answer));
    },
    'tool update': async invocation => {
      const tool = invocation.args[0];
      if (tool === undefined || tool === '') return usage('name the tool: fy tool update <tool>');
      const to = textOf(invocation, 'to');
      const named = textOf(invocation, 'project');
      const offer = async (project: string) =>
        ToolApprovalSchema.parse(
          await client.call('GET /v1/tools/update-offer', {
            query: { tool, project },
            timeoutMs: FETCH_REQUEST_MS,
          }),
        );
      const rows = async () =>
        ToolUpdatesAnswerSchema.parse(
          await client.call('GET /v1/tools/updates', {
            query: { tool, ...(named === undefined ? {} : { project: named }) },
            timeoutMs: FETCH_REQUEST_MS,
          }),
        );
      if (to === undefined) {
        const answer = await rows();
        // Each update is resolved to its exact program before it is shown; one that cannot be says why.
        const offers = new Map<string, ToolApproval | string>();
        for (const row of answer.rows)
          if (row.next !== undefined)
            offers.set(
              row.project.id,
              await offer(row.project.id).catch((error: unknown) =>
                error instanceof Error ? error.message : String(error),
              ),
            );
        return print(invocation, answer, renderUpdates(tool, answer, offers));
      }
      const seen = textOf(invocation, 'seen');
      const found = (await rows()).rows;
      const only = found.length === 1 ? found[0] : undefined;
      let approve: ToolApproval;
      // The revision it already asks for: only its build is started again, and nothing needs to be seen.
      if (only !== undefined && seen === undefined && revisionOf(only.current.ref) === to)
        approve = { install: only.install, from: only.current, to: only.current };
      else {
        if (seen === undefined)
          return usage(`copy the whole command \`fy tool update ${tool}\` prints: it ends with --seen <mark>`);
        approve = await offer(named ?? only?.project.id ?? '');
        if (revisionOf(approve.to.ref) !== to || approvalMark(approve) !== seen)
          return usage(`${CHANGED_SINCE}: run \`fy tool update ${tool}\` again`);
      }
      const answer = orHeld(ToolMovedAnswerSchema).parse(
        await client.call('POST /v1/tools/update', {
          body: { tool, approve, ...(named === undefined ? {} : { project: named }) },
          timeoutMs: FETCH_REQUEST_MS,
        }),
      );
      return print(invocation, answer, isToolHeld(answer) ? renderHeld(answer) : renderUpdated(answer));
    },
    'tool undo': async invocation => {
      const tool = invocation.args[0];
      if (tool === undefined || tool === '') return usage('name the tool: fy tool undo <tool>');
      const answer = orHeld(ToolMovedAnswerSchema).parse(
        await client.call('POST /v1/tools/undo', { body: { tool, ...project(invocation) } }),
      );
      return print(invocation, answer, isToolHeld(answer) ? renderHeld(answer) : renderUndo(answer));
    },
    'tool use': async invocation => {
      const [tool, install] = invocation.args;
      if (tool === undefined || install === undefined)
        return usage('name the tool and the install: fy tool use <tool> <install>');
      const answer = orHeld(ToolUseAnswerSchema).parse(
        await client.call('POST /v1/tools/use', { body: { tool, install, ...project(invocation) } }),
      );
      return print(invocation, answer, isToolHeld(answer) ? renderHeld(answer) : renderUse(answer));
    },
  };
}
