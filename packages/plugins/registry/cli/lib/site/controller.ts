/**
 * `fy registry site <registry> --namespace <ns> --out <folder>`: this registry's MCP items as a static site in the official
 * MCP registry format, plus the signed export beside it, written into a folder on THIS machine. It never uploads. Every
 * file is printed in full first; the folder is judged by the one rule the app uses (`planSiteWrite`): empty, or made by this
 * before and unchanged, and nothing is overwritten or deleted that it did not write.
 */
import { resolve } from 'node:path';
import { planSiteWrite } from '../../../contract/site-folder.ts';
import { SiteNamespaceSchema, type SiteFile } from '../../../contract/wire/registry-site.ts';
import type { IRegistryFileWriter, IRegistryGateway, IRegistryOutput, IRegistryPrompt } from '../registry/ports.ts';
import { resolveRegistry } from '../registry/resolve.ts';
import { visibleText } from '../registry/render.ts';
import type { ISiteFolder, ISiteGateway } from './ports.ts';

const AFFIRMATIVE = /^(y|yes)$/iu;

export interface SiteMakeOptions {
  readonly namespace?: string;
  readonly out?: string;
  readonly yes?: boolean;
  readonly json?: boolean;
}

export interface SiteControllerDeps {
  readonly registries: Pick<IRegistryGateway, 'list'>;
  readonly gateway: ISiteGateway;
  readonly folder: ISiteFolder;
  readonly writer: IRegistryFileWriter;
  readonly out: IRegistryOutput;
  readonly prompt: IRegistryPrompt;
  readonly interactive: boolean;
  readonly cwd: string;
}

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

export class SiteController {
  constructor(private readonly deps: SiteControllerDeps) {}

  async make(registry: string, options: SiteMakeOptions): Promise<void> {
    const { out } = this.deps;
    if (options.namespace === undefined)
      throw new Error('say your namespace with --namespace, a reverse-DNS name such as io.github.<your name>');
    if (options.out === undefined) throw new Error('say the folder to write into with --out <folder>');
    const namespace = SiteNamespaceSchema.safeParse(options.namespace);
    if (!namespace.success) throw new Error(`--namespace: ${namespace.error.issues[0]?.message ?? 'not a namespace'}`);
    const found = resolveRegistry((await this.deps.registries.list()).registries, registry);
    const folder = resolve(this.deps.cwd, options.out);
    const preview = await this.deps.gateway.preview({ registryId: found.id, namespace: namespace.data });
    const view = await this.deps.folder.view(folder);
    const plan = await planSiteWrite(view, preview.files);
    if (!plan.ok) throw new Error(`${plan.sentence}\n${plan.names.map(name => `  ${name}`).join('\n')}`);
    if (options.json === true)
      out.diagnostic(JSON.stringify({ phase: 'preview', files: preview.files.map(file => file.path) }));
    else out.success(this.#render(preview.files, preview.leftOut, preview.carriedOnlyBySignedFile));
    if (options.yes !== true) {
      if (!this.deps.interactive) throw new Error('nobody to ask on this terminal — pass --yes to go ahead');
      const answer = await this.deps.prompt.ask(
        `Write these ${plural(plan.files.length, 'file')} into ${folder}? [y/N]`,
      );
      if (!AFFIRMATIVE.test(answer.trim())) throw new Error('cancelled — nothing was written');
    }
    await this.deps.folder.ensure(folder);
    for (const file of plan.files) {
      const target = resolve(folder, file.path);
      const parent = resolve(target, '..');
      if (parent !== folder) await this.deps.folder.ensure(parent);
      await this.deps.writer.write(target, file.text, await this.deps.writer.exists(target));
    }
    const paths = plan.files.map(file => file.path);
    out.success(
      options.json === true
        ? JSON.stringify({ folder, files: paths, servers: preview.servers, leftOut: preview.leftOut }, null, 2)
        : `Wrote ${plural(paths.length, 'file')} into ${folder}. Nothing was uploaded.\nNext: put this folder on a static host, then paste its address into Registries › Add a registry › Marketplace site.`,
    );
  }

  #render(files: readonly SiteFile[], leftOut: readonly { name: string; reason: string }[], skills: number): string {
    const lines = [`This makes ${plural(files.length, 'file')}. Here is every one, in full.`];
    for (const file of files) lines.push('', `── ${file.path} ──`, visibleText(file.text.trimEnd()));
    lines.push('');
    for (const item of leftOut) lines.push(`Not in this site: ${item.name} — ${item.reason}`);
    lines.push(
      skills > 0
        ? `Skills are not in this format (${plural(skills, 'item')} here). The signed file, ferretry-registry.json, carries them.`
        : 'Skills are not in this format. The signed file, ferretry-registry.json, carries them.',
    );
    return lines.join('\n');
  }
}
