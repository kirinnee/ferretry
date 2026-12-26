import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { BUILD_TIME, PREVIEW_BUILD, previewUpdateEnvironment } from '@ferretry/kernel/contract';
import type { TerminalIo } from '@ferretry/kernel/manifest';
import { PREVIEW_INSTALLER, readCappedText } from '@ferretry/std';
import NIX_UPDATE from '../../../../../scripts/release/nix-update.sh' with { type: 'text' };
import OLD_COPIES from '../../../../../scripts/release/old-copies.sh' with { type: 'text' };
import UPDATE from '../../../../../scripts/release/update.sh' with { type: 'text' };
import type { Environment } from '../../lib/credential.ts';
import { classifyInstallMethod, parsePreviewText, type PreviewBuild, previewTextUrl } from '../../lib/update/ports.ts';
import {
  type Copies,
  type PreviewJob,
  type PreviewUpdateDeps,
  previewWayFor,
  updatePreview,
} from '../../lib/update/preview.ts';
import type { DaemonUpdateOptions, DaemonUpdaterDeps } from '../../lib/update/updater.ts';
import type { Fetcher } from '../daemon/http-transport.ts';

const SCRIPTS: Readonly<Record<PreviewJob['script'], string>> = {
  'update.sh': UPDATE,
  'nix-update.sh': NIX_UPDATE,
  'old-copies.sh': OLD_COPIES,
};

/** The newest preview by its `preview.txt`, past every cache; `undefined` when it cannot be read. */
async function newestPreview(fetcher: Fetcher): Promise<PreviewBuild | undefined> {
  try {
    const response = await fetcher(previewTextUrl(), { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    const text = response.ok ? await readCappedText(response, 4 * 1024) : undefined;
    return text === undefined ? undefined : parsePreviewText(text);
  } catch {
    return undefined;
  }
}

interface PreviewInputs {
  readonly environment: Environment;
  readonly home: string;
  readonly version: string;
  readonly io: TerminalIo;
  readonly fetcher: Fetcher;
}
type PreviewMachine = Pick<
  DaemonUpdaterDeps,
  'clientName' | 'prompt' | 'interactive' | 'reports' | 'clock' | 'facts' | 'lifecycle' | 'updateView'
>;

/** `fy update` on an install that follows the preview, and its exit code; `undefined` on any other: the updater of releases goes on. */
export async function previewUpdate(
  options: DaemonUpdateOptions,
  machine: PreviewMachine,
  inputs: PreviewInputs,
  previewBuild = PREVIEW_BUILD,
): Promise<number | undefined> {
  const facts = await machine.facts.facts(machine.lifecycle.installed());
  const way = previewWayFor(options, facts, classifyInstallMethod(facts), previewBuild);
  return way === undefined ? undefined : await updatePreview(way, options, previewDepsOf(machine, inputs));
}

/** The preview's update over this machine: the ports of the updater of releases, and the scripts of this program. */
function previewDepsOf(machine: PreviewMachine, inputs: PreviewInputs): PreviewUpdateDeps {
  const { io } = inputs;
  return {
    own: { stamp: BUILD_TIME, version: inputs.version },
    clientName: machine.clientName,
    macLine: PREVIEW_INSTALLER,
    newest: () => newestPreview(inputs.fetcher),
    run: (job, say) => runPreviewScript(job, inputs.environment, say),
    copies: () => homeCopies(inputs.home),
    mayRemoveOldCopies: async () => {
      // Looked at first: the question itself would start a Ferretry that is off, and the update would then not know that it was.
      if ((await machine.lifecycle.probe()) === undefined) return false;
      const view = await machine.updateView.view();
      return view?.removeOldCopies === true && view.settled === true;
    },
    writeReport: (path, body) => machine.reports.writePrivate(path, body),
    ask: question => machine.prompt.ask(question),
    interactive: machine.interactive(),
    out: line => io.out(`${line}\n`),
    err: line => io.err(`${line}\n`),
    nowMs: () => machine.clock.now(),
  };
}

/** `folder` first, and once: what this one starts keeps its `PATH` in the service, and every update would add one more. */
const firstOnPath = (folder: string, path: string): string =>
  [folder, ...path.split(':').filter(entry => entry !== folder)].join(':');

/** Hands each whole line of `stream` to `say`. */
async function lines(stream: ReadableStream<Uint8Array>, say: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of stream) {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = parts.pop() ?? '';
    for (const line of parts) say(line);
  }
  if (rest !== '') say(rest);
}

/**
 * Runs one of this program's own scripts from a folder only this person can read. `bash -p` reads no `BASH_ENV` and takes no
 * functions from the environment, and the environment itself is the list the kernel keeps.
 *
 * Ctrl-C reaches the script, which starts Ferretry again before it ends: this program waits for that instead of ending first.
 */
export async function runPreviewScript(
  job: PreviewJob,
  environment: Readonly<Record<string, string | undefined>>,
  say: (line: string) => void,
): Promise<number> {
  const folder = await mkdtemp(join(tmpdir(), 'fy-update-'));
  const wait = (): void => {};
  const signals = ['SIGINT', 'SIGHUP', 'SIGTERM'] as const;
  for (const signal of signals) process.on(signal, wait);
  try {
    await chmod(folder, 0o700);
    const file = join(folder, job.script);
    await writeFile(file, SCRIPTS[job.script], { mode: 0o600 });
    const clean = previewUpdateEnvironment(environment);
    const child = Bun.spawn(['bash', '-p', file, ...job.args], {
      cwd: folder,
      env: { ...clean, ...job.variables, PATH: firstOnPath(job.bin, clean.PATH ?? '/usr/bin:/bin') },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    await Promise.all([lines(child.stdout, say), lines(child.stderr, say)]);
    return await child.exited;
  } finally {
    for (const signal of signals) process.off(signal, wait);
    await rm(folder, { recursive: true, force: true });
  }
}

/** The copies the scripts made beside `home` (`<home>-before-<date>`), and what `du` says they take. */
export async function homeCopies(home: string): Promise<Copies> {
  const parent = dirname(home);
  const copy = new RegExp(`^${RegExp.escape(basename(home))}-before-[0-9]{8}-[0-9]{6}$`, 'u');
  const found = (await readdir(parent)).filter(name => copy.test(name)).map(name => join(parent, name));
  const sizeOf = async (
    folders: readonly string[],
  ): Promise<{ readonly count: number; readonly kilobytes: number }> => {
    if (folders.length === 0) return { count: 0, kilobytes: 0 };
    const du = Bun.spawn(['du', '-skc', ...folders], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
    const total = (await new Response(du.stdout).text()).trim().split('\n').at(-1) ?? '';
    await du.exited;
    return { count: folders.length, kilobytes: Number.parseInt(total, 10) || 0 };
  };
  const marked = new Set(await readdir(parent));
  const unmarked = found.filter(folder => !marked.has(`${basename(folder)}.update-copy`));
  return { ...(await sizeOf(found)), unmarked: await sizeOf(unmarked) };
}
