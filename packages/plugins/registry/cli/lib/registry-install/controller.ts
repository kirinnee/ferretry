import { STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { resolve } from 'node:path';
import {
  installHarnesses,
  isInstallHarness,
  readSharedRegistryFile,
  SHARED_REGISTRY_FILE_MAX_BYTES,
  type RegistryInstallPreview,
  type RegistryInstallTarget,
  type RegistrySecretBindings,
  type SharedRegistryItem,
  type SignedRegistryManifest,
} from '../../../contract/wire/index.ts';
import { daemonRefusal } from '../refusal.ts';
import type {
  IRegistryFileReader,
  IRegistryInstallGateway,
  IRegistryInstallOutput,
  IRegistryInstallPrompt,
} from './ports.ts';
import { renderInstalls, renderPreview } from './render.ts';

export interface RegistryInstallDeps {
  readonly gateway: IRegistryInstallGateway;
  readonly files: IRegistryFileReader;
  readonly out: IRegistryInstallOutput;
  readonly prompt: IRegistryInstallPrompt;
  readonly interactive: boolean;
  readonly cwd: string;
  readonly binaryName: string;
  /** The host clock, for the review's age and wait lines. */
  readonly nowMs?: () => number | undefined;
}

export interface RegistryInstallOptions {
  readonly machine?: boolean;
  readonly item?: string;
  readonly project?: string;
  readonly harness?: string;
  readonly runtime?: string;
  readonly profile?: string;
  readonly bind: readonly string[];
  readonly unbound: readonly string[];
  readonly older?: boolean;
  readonly yes?: boolean;
  readonly json?: boolean;
}

/** `--json`: stdout carries exactly one protocol payload; the preview, when there is one, goes to stderr. */
export interface RegistryInstallJsonOption {
  readonly json?: boolean;
}

/** A sentence for the person, thrown inside the controller and printed once at its edge. */
class Stop extends Error {}

/**
 * `--json` is for scripts, which cannot read a review and answer y/N, so it needs `--yes`. A person at a
 * terminal who wants to read the review first runs the verb without `--json`.
 */
const JSON_NEEDS_YES =
  '--json is for scripts, so it needs --yes too. To read the review and answer yourself, run this without --json.';

const isYes = (answer: string): boolean => ['y', 'yes'].includes(answer.trim().toLowerCase());

/** `fy registry install <file>`, `fy registry installs`, `fy registry uninstall <id>` (docs/registry.md § Installing). */
export class RegistryInstallController {
  constructor(private readonly deps: RegistryInstallDeps) {}

  async install(path: string, options: RegistryInstallOptions): Promise<void> {
    await this.#guarded(async () => {
      if (options.json === true && options.yes !== true) throw new Stop(JSON_NEEDS_YES);
      const target = this.#target(options);
      const bindFlags = this.#bindFlags(options);
      const item = await this.#readItem(path, options.item);
      const preview = await this.deps.gateway.previewRegistryInstall(target.scope, {
        signedManifest: item.signedManifest,
        item: item.item,
        target,
        ...(options.older === true ? { allowOlder: true as const } : {}),
      });
      if (options.json === true) this.deps.out.diagnostic(JSON.stringify({ phase: 'preview', preview }));
      else this.deps.out.report(renderPreview(preview, this.deps.nowMs?.()));
      const secretBindings = await this.#bindings(preview, bindFlags);
      if (
        !(await this.#confirm(
          preview.replaces === undefined ? 'Install this?' : 'Replace the installed copy?',
          options.yes,
        ))
      )
        return;
      const installed = await this.deps.gateway.applyRegistryInstall(target.scope, {
        previewId: preview.previewId,
        secretBindings,
      });
      if (options.json === true) {
        this.deps.out.success(JSON.stringify(installed, null, 2));
        return;
      }
      this.deps.out.success(
        `Installed ${installed.install.provenance.name} (${installed.install.installId}) in ${installed.install.destination}.`,
      );
      for (const note of installed.notes) this.deps.out.report(note);
    });
  }

  async installs(options: RegistryInstallJsonOption = {}): Promise<void> {
    await this.#guarded(async () => {
      const list = await this.deps.gateway.registryInstalls();
      if (options.json === true) this.deps.out.success(JSON.stringify(list, null, 2));
      else this.deps.out.report(renderInstalls(list.installs));
    });
  }

  async uninstall(installId: string, options: { readonly yes?: boolean } & RegistryInstallJsonOption): Promise<void> {
    await this.#guarded(async () => {
      if (options.json === true && options.yes !== true) throw new Stop(JSON_NEEDS_YES);
      const found = (await this.deps.gateway.registryInstalls()).installs.find(
        install => install.installId === installId,
      );
      if (found === undefined)
        throw new Stop(`No install ${installId}. List them with: ${this.deps.binaryName} registry installs`);
      if (!(await this.#confirm(`Remove ${found.provenance.name} from ${found.destination}?`, options.yes))) return;
      const removed = await this.deps.gateway.removeRegistryInstall(found.target.scope, installId);
      this.deps.out.success(
        options.json === true
          ? JSON.stringify(removed, null, 2)
          : [`Removed ${removed.provenance.name} from ${removed.destination}.`, ...(removed.notes ?? [])].join('\n'),
      );
    });
  }

  async #guarded(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      const refusal = daemonRefusal(error);
      if (error instanceof Stop) this.#fail(error.message);
      else if (refusal?.code === STEP_UP_REQUIRED_CODE)
        this.#fail(
          'Nothing was changed. This daemon wants the owner to confirm with a passkey. Confirm in the Ferretry app, then run this again.',
        );
      else if (refusal !== undefined) this.#fail(`Nothing was changed. ${refusal.message}`);
      else throw error;
    }
  }

  #fail(message: string): void {
    this.deps.out.error(message);
    this.deps.out.setExitCode(1);
  }

  #target(options: RegistryInstallOptions): RegistryInstallTarget {
    const project = options.project !== undefined;
    const runtime = options.runtime !== undefined;
    if (options.machine === true) {
      if (project || runtime || options.profile !== undefined || options.harness !== undefined)
        throw new Stop('--machine cannot be combined with project or runtime target options.');
      return { scope: 'machine' };
    }
    if (project === runtime)
      throw new Stop(
        `Name where it goes: --project <root> --harness ${installHarnesses().join('|')}, --runtime <name> --profile <name>, or --machine for a package.`,
      );
    if (project) {
      if (options.harness === undefined || !isInstallHarness(options.harness))
        throw new Stop(
          `A project install needs ${installHarnesses()
            .map(word => `--harness ${word}`)
            .join(' or ')}.`,
        );
      return { scope: 'project', projectRoot: resolve(this.deps.cwd, options.project ?? ''), harness: options.harness };
    }
    if (options.profile === undefined) throw new Stop('A runtime install needs --profile <name>.');
    return { scope: 'runtime', runtime: options.runtime ?? '', profile: options.profile };
  }

  #bindFlags(options: RegistryInstallOptions): Map<string, string | null> {
    const flags = new Map<string, string | null>();
    for (const entry of options.bind) {
      const at = entry.indexOf('=');
      if (at < 1 || at === entry.length - 1) throw new Stop(`--bind needs PLACEHOLDER=MY_SECRET, not "${entry}".`);
      this.#set(flags, entry.slice(0, at), entry.slice(at + 1));
    }
    for (const placeholder of options.unbound) this.#set(flags, placeholder, null);
    return flags;
  }

  #set(flags: Map<string, string | null>, placeholder: string, own: string | null): void {
    if (flags.has(placeholder))
      throw new Stop(`${placeholder} is named twice. Give each placeholder one --bind or one --unbound.`);
    flags.set(placeholder, own);
  }

  async #readItem(
    path: string,
    wanted: string | undefined,
  ): Promise<{ signedManifest: SignedRegistryManifest; item: SharedRegistryItem }> {
    const size = await this.deps.files.size(path).catch((error: unknown) => {
      throw new Stop(`Cannot read ${path}: ${(error as Error).message}`);
    });
    if (size > SHARED_REGISTRY_FILE_MAX_BYTES)
      throw new Stop('This registry file is larger than 32 MiB, so it was not read.');
    const text = await this.deps.files.read(path, SHARED_REGISTRY_FILE_MAX_BYTES).catch((error: unknown) => {
      throw new Stop(`Cannot read ${path}: ${(error as Error).message}`);
    });
    const reading = readSharedRegistryFile(text);
    if (!reading.ok) throw new Stop(reading.reason);
    const { items, signedManifest } = reading.file;
    const names = items.map(item => item.name);
    const matches = wanted === undefined ? items : items.filter(item => item.name === wanted);
    if (matches.length === 0)
      throw new Stop(
        items.length === 0
          ? 'This file carries no items.'
          : `No item called ${wanted ?? ''} in this file. It carries: ${names.join(', ')}.`,
      );
    const [item] = matches;
    if (matches.length > 1 || item === undefined)
      throw new Stop(`This file carries several items: ${names.join(', ')}. Choose one with --item <name>.`);
    return { signedManifest, item };
  }

  async #bindings(preview: RegistryInstallPreview, flags: Map<string, string | null>): Promise<RegistrySecretBindings> {
    const asked = new Set(preview.secrets.map(secret => secret.placeholder));
    for (const placeholder of flags.keys())
      if (!asked.has(placeholder)) throw new Stop(`This item does not ask for ${placeholder}.`);
    const bindings: Record<string, string | null> = {};
    for (const secret of preview.secrets) {
      const given = flags.get(secret.placeholder);
      if (given !== undefined) {
        bindings[secret.placeholder] = given;
        continue;
      }
      if (!this.deps.interactive)
        throw new Stop(
          `${secret.placeholder} needs an answer: --bind ${secret.placeholder}=<your secret> or --unbound ${secret.placeholder}.`,
        );
      const answer = (
        await this.deps.prompt.ask(
          `Which of your secrets fills ${secret.placeholder}? (a secret name, or empty to leave it unbound)`,
        )
      ).trim();
      bindings[secret.placeholder] = answer === '' ? null : answer;
    }
    return bindings;
  }

  async #confirm(question: string, yes: boolean | undefined): Promise<boolean> {
    const { out } = this.deps;
    if (yes === true) return true;
    if (!this.deps.interactive) {
      out.error('Nothing was changed: this needs a yes. Re-run with --yes to go ahead without being asked.');
      out.setExitCode(1);
      return false;
    }
    if (isYes(await this.deps.prompt.ask(`${question} [y/N]`))) return true;
    out.warn('Nothing was changed.');
    out.setExitCode(1);
    return false;
  }
}
