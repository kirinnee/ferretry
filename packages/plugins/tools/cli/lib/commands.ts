import { z } from 'zod';
import type { PluginClient, TerminalIo, VerbHandler, VerbInvocation } from '@ferretry/kernel/manifest';
import {
  SECRET_NAME,
  SecretNameSchema,
  isToolHeld,
  ToolAddAnswerSchema,
  type ToolAddRequest,
  ToolHeldAnswerSchema,
  ToolListAnswerSchema,
  ToolNameSchema,
  ToolRemoveAnswerSchema,
  ToolShowAnswerSchema,
  ToolUseAnswerSchema,
} from '../../contract/index.ts';
import { type PackageFolder, readPackageFolder } from './package-folder.ts';
import { renderAdd, renderHeld, renderList, renderRemove, renderShow, renderUse } from './render.ts';

/** An answer that may be the writer's "held for the owner" instead of the act's own. */
const orHeld = <T extends z.ZodType>(schema: T) => z.union([ToolHeldAnswerSchema, schema]);

const OK = 0;
const USAGE = 2;
type ToolVerb = 'tool add' | 'tool ls' | 'tool show' | 'tool rm' | 'tool use';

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
    'tool ls': async invocation => {
      const answer = ToolListAnswerSchema.parse(await client.call('GET /v1/tools', asks(invocation)));
      return print(invocation, answer, renderList(answer));
    },
    'tool show': async invocation => {
      const tool = invocation.args[0];
      if (tool === undefined || tool === '') return usage('name the tool: fy tool show <tool>');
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
