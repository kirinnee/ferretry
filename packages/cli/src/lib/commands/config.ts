/**
 * `fy config check|path|schema|status|show|write|confirm|discard|guide` (docs/config-files.md; parity rows V-0189 … V-0197).
 *
 * Every verb is composed over the kernel's own configuration routes, through the guarded client: what is in effect and
 * what is wrong (`GET /v1/config/status`), one file and the etag to edit it against (`GET /v1/config/file`), a checked
 * edit (`PUT /v1/config/file`, refused whole with the located problems unless it checks) and the owner's confirmation
 * of a held edit (`POST /v1/config/confirm`, named by the etag that was reviewed). The CLI holds no rule of its own:
 * validation, the hold on a loosening and the refusal of a raw secret are the daemon's, so this can only ever say what
 * the daemon said. `guide` and `path` of the directory are the shell's alone.
 *
 * `path` and `schema <name>` need no daemon: the directory is `<home>/config` and a schema is the file the daemon
 * published under `config/.schema/`. GAP: `check` and the schema LIST still ask the daemon (any `fy` command starts
 * one), because only it holds the plugins' declarations that say which files exist and what each must contain.
 */
import { heldSaveInTerminal } from '@ferretry/kernel/contract';
import { SCHEMA_FOLDER, SCHEMA_MANIFEST } from '@ferretry/std/yaml';
import { z } from 'zod';
import { outputIsTerminal, terminalLine, visibleControls, visibleJson } from '@ferretry/kernel/contract';
import { daemonUrlPinned } from '../address.ts';
import { DaemonRefusal, EXIT } from '../errors.ts';
import type { ShellContext, ShellVerb } from '../shell-context.ts';
import { setUpFerretrySkill } from './config-guide.ts';

const NonEmpty = z.string().min(1);

const IssueSchema = z.looseObject({
  path: NonEmpty,
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
  severity: z.enum(['error', 'warning']),
  message: NonEmpty,
  fix: z.string().optional(),
});
type Issue = z.infer<typeof IssueSchema>;

const PendingSchema = z.looseObject({
  path: NonEmpty,
  etag: NonEmpty,
  changes: z.array(NonEmpty).min(1),
});
type Pending = z.infer<typeof PendingSchema>;

/** One waiting change as the status lists it: with the key paths that differ when the daemon says them (never a value). */
const WaitingSchema = PendingSchema.extend({
  keys: z.array(z.string()).optional(),
  keysMore: z.number().int().positive().optional(),
});
type Waiting = z.infer<typeof WaitingSchema>;

const StatusSchema = z.looseObject({
  directory: NonEmpty,
  files: z.array(z.looseObject({ path: NonEmpty, kind: NonEmpty, schema: z.string().optional(), state: z.string() })),
  issues: z.array(IssueSchema),
  pending: z.array(WaitingSchema),
});
type Status = z.infer<typeof StatusSchema>;

const FileSchema = z.looseObject({
  path: NonEmpty,
  absolutePath: z.string().optional(),
  exists: z.boolean(),
  text: z.string(),
  etag: NonEmpty,
  state: z.string().optional(),
  issues: z.array(IssueSchema).optional(),
});

export const PutSchema = z.looseObject({
  path: NonEmpty,
  etag: NonEmpty,
  outcome: z.enum(['applied', 'pending']),
  pending: PendingSchema.optional(),
});

/** What a write of `file` came to, in one sentence: in effect, or held for the owner with the command that confirms it. */
export const writtenSentence = (
  written: z.infer<typeof PutSchema>,
  file: string,
  bin: string,
  joined = false,
): string =>
  written.outcome === 'applied'
    ? `Wrote ${file}; it is in effect (etag ${written.etag}).`
    : heldSaveInTerminal({
        file,
        binary: bin,
        sentences: written.pending?.changes ?? [],
        joined,
      });

const ConfirmSchema = z.looseObject({ path: NonEmpty, confirmed: z.boolean(), reason: z.string().optional() });
const DiscardSchema = z.looseObject({ path: NonEmpty, discarded: z.boolean() });

const InvalidBodySchema = z.looseObject({ error: NonEmpty, issues: z.array(IssueSchema) });

const on = (ctx: ShellContext, name: string): boolean => {
  const value = ctx.invocation.options[name];
  return value === true || value === 'true';
};

const text = (ctx: ShellContext, name: string): string | undefined => {
  const value = ctx.invocation.options[name];
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? (value[value.length - 1] as string | undefined) : undefined;
};

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

/** The mark every line after the first of a sentence carries: text a file or a ferret wrote must not pass for a line of ours. */
const CONTINUED = '    | ';

/**
 * A sentence that holds lines to copy (the limits to write in usage.yaml): each line is made safe for a terminal on its own and keeps its
 * leading spaces behind the mark, so the YAML shown is the YAML to paste. A one-line sentence is untouched.
 */
const keepingLines = (text: string): string =>
  text
    .split('\n')
    .map((line, index) => (index === 0 ? '' : CONTINUED + (/^ */u.exec(line)?.[0] ?? '')) + terminalLine(line))
    .join('\n');

/** One issue as a line a person (or an agent) can jump to: `path:line:col severity: message`, then the fix. */
function renderIssue(issue: Issue): string {
  // A bad key's own name is repeated in the message, and a file or a ferret wrote it: made safe for one line first.
  const path = terminalLine(issue.path);
  const where = issue.line === undefined ? path : `${path}:${String(issue.line)}:${String(issue.column ?? 1)}`;
  return `${where} ${issue.severity}: ${keepingLines(issue.message)}${issue.fix === undefined ? '' : `\n  fix: ${terminalLine(issue.fix)}`}`;
}

/**
 * One held edit, and the command that confirms it. Every word in it came from a file or a ferret, so each is made safe for
 * one terminal line first (`terminalLine`). `withEtag` also prints the FULL etag, as the list under `config confirm` does.
 */
function renderPending(pending: Waiting, bin: string, withEtag = false): string {
  const file = terminalLine(pending.path);
  return [
    `${file} waits for your confirmation: ${pending.changes.map(terminalLine).join('; ')}`,
    ...(withEtag ? [`  etag: ${terminalLine(pending.etag)}`] : []),
    `  confirm: ${bin} config confirm ${file}`,
  ].join('\n');
}

/**
 * Whether a waiting change is a REMOVAL, from its etag: today every held removal has the one word `absent` (so the etag proves
 * nothing there); the daemon is to give it `absent:<digest>`, a real etag. The ONE place that knows both spellings.
 */
const isRemoval = (etag: string): boolean => etag === BARE_REMOVAL_ETAG || etag.startsWith(`${BARE_REMOVAL_ETAG}:`);
const BARE_REMOVAL_ETAG = 'absent';

/** More than this many sentences: the count is said before the list and again in the question, so nothing scrolls away unseen. */
const MANY = 5;

/**
 * What `config confirm <file>` shows BEFORE it asks. The sentences name only what LOOSENS; the file goes into effect whole, so
 * the text says so and where to read all of it. A REMOVED file is said as that: its defaults apply, or, with none, it is gone.
 */
function renderToConfirm(pending: Waiting, removed: boolean, bin: string, notes: readonly Issue[] = []): string {
  const file = terminalLine(pending.path);
  const keys = (pending.keys ?? []).map(terminalLine);
  const many = pending.changes.length > MANY;
  return [
    removed
      ? `${file} was REMOVED. Confirming that takes it away: where the file has defaults they apply, and where it has none it is gone. That loosens this:`
      : `${file} has a change waiting for you. It loosens this:`,
    ...(many ? [`ALL ${String(pending.changes.length)} of these:`] : []),
    ...pending.changes.map(change => `  - ${terminalLine(change)}`),
    // The same notes the app card shows under the sentences ("not in effect yet", and the like), so a yes is never given beside a silent dead setting.
    ...notes.map(note => `  note: ${terminalLine(note.message)}`),
    ...(keys.length === 0
      ? []
      : [`  keys: ${keys.join(', ')}${pending.keysMore === undefined ? '' : ` and ${String(pending.keysMore)} more`}`]),
    ...(removed
      ? []
      : [
          `ALL of the file goes into effect, also changes that are not listed here. Read it: ${bin} config show ${file}`,
        ]),
    `etag: ${terminalLine(pending.etag)}`,
  ].join('\n');
}

/** What was shown, as one comparable value: the etag, every sentence and every key path, in order. */
const shownOf = (pending: Waiting): string =>
  JSON.stringify([pending.etag, pending.changes, pending.keys ?? null, pending.keysMore ?? null]);

/** The whole report: every issue, every held edit, and one summary line. */
function renderConfigReport(
  report: { readonly files: number; readonly issues: readonly Issue[]; readonly pending: readonly Pending[] },
  bin: string,
): string {
  const errors = report.issues.filter(issue => issue.severity === 'error').length;
  const warnings = report.issues.length - errors;
  return [
    ...report.issues.map(renderIssue),
    ...report.pending.map(pending => renderPending(pending, bin)),
    `${plural(report.files, 'file')} checked: ${plural(errors, 'error')}, ${plural(warnings, 'warning')}, ${String(report.pending.length)} waiting for confirmation.`,
  ].join('\n');
}

export const KERNEL = 'kernel' as const;

const readStatus = async (ctx: ShellContext): Promise<Status> =>
  StatusSchema.parse(await ctx.client(KERNEL).call('GET /v1/config/status'));

/** What waits in one file (the sentences of `GET /v1/config/status`); empty when the daemon cannot say. */
export const waitingSentences = async (ctx: ShellContext, path: string): Promise<readonly string[]> =>
  (await readStatus(ctx).catch(() => undefined))?.pending.find(item => item.path === path)?.changes ?? [];

export const readFile = async (ctx: ShellContext, path: string): Promise<z.infer<typeof FileSchema>> =>
  FileSchema.parse(await ctx.client(KERNEL).call('GET /v1/config/file', { query: { path } }));

/**
 * The configuration directory this invocation is about. With no `FY_URL` the daemon is this home's own, so the answer is
 * `<home>/config` with no daemon asked. A pinned `FY_URL` names a daemon that may keep another home, and `check` and
 * `write` go to it, so the directory is the one it reports.
 */
/** The manifest's text as JSON: a list of schema file names; anything else lists nothing. */
const ManifestSchema = z
  .string()
  .transform(text => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  })
  .pipe(z.array(z.string()));

const configDirectory = async (ctx: ShellContext): Promise<string> =>
  daemonUrlPinned(ctx.world.environment) ? (await readStatus(ctx)).directory : `${ctx.world.home}/config`;

/**
 * One schema the daemon published under `directory`, with no daemon asked: only a name its manifest lists, and only
 * as a regular file (never through a link). `undefined` when it is not there, so the caller asks the daemon.
 */
const publishedSchema = async (ctx: ShellContext, directory: string, file: string): Promise<string | undefined> => {
  const read = async (name: string) => await ctx.world.readRegularText?.(`${directory}/${SCHEMA_FOLDER}/${name}`);
  const names = ManifestSchema.safeParse(await read(SCHEMA_MANIFEST));
  return names.success && names.data.includes(file) ? await read(file) : undefined;
};

const binary = (ctx: ShellContext): string => ctx.world.identity.binary;

const needs = (ctx: ShellContext, what: string, example: string): undefined => {
  ctx.world.io.err(`name ${what}: \`${binary(ctx)} config ${example}\`\n`);
  return undefined;
};

/** `fy config check`: every file as the daemon holds it; exits non-zero on an error. */
export const configCheckVerb: ShellVerb = async ctx => {
  const status = await readStatus(ctx);
  const report = { files: status.files.length, issues: status.issues, pending: status.pending };
  ctx.world.io.out(`${on(ctx, 'json') ? JSON.stringify(report, null, 2) : renderConfigReport(report, binary(ctx))}\n`);
  return status.issues.some(issue => issue.severity === 'error') ? EXIT.failure : EXIT.ok;
};

/** `fy config status`: what the daemon has in effect. */
export const configStatusVerb: ShellVerb = async ctx => {
  const status = await readStatus(ctx);
  ctx.world.io.out(
    `${
      on(ctx, 'json')
        ? JSON.stringify(status, null, 2)
        : `${status.directory}\n${renderConfigReport({ files: status.files.length, issues: status.issues, pending: status.pending }, binary(ctx))}`
    }\n`,
  );
  return EXIT.ok;
};

/** A file path as a person types it: relative, inside the directory, never a way out of it. */
const SAFE_RELATIVE = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._/-]+$/u;

/** `fy config path [file]`: the directory, or one file in it. */
export const configPathVerb: ShellVerb = async ctx => {
  const directory = await configDirectory(ctx);
  const file = ctx.invocation.args[0];
  if (file === undefined) {
    ctx.world.io.out(`${directory}\n`);
    return EXIT.ok;
  }
  if (!SAFE_RELATIVE.test(file) || !file.endsWith('.yaml')) {
    ctx.world.io.err(
      `${file} is not a Ferretry configuration file: name one relative to the directory, such as machine.yaml or logins/<id>.yaml (\`${binary(ctx)} config status\` lists them)\n`,
    );
    return EXIT.failure;
  }
  ctx.world.io.out(`${directory}/${file}\n`);
  return EXIT.ok;
};

/** A schema named by its stem (`runtimes--item`, `warden.json`), never by a path. */
const SCHEMA_STEM = /^[a-z0-9-]+(?:\.json)?$/u;

/** The schema's file stem a person named: `runtimes--item`, `runtimes--item.json`, or a file the daemon holds. */
const schemaFileOf = (status: Status, named: string): string | undefined => {
  const byFile = status.files.find(file => file.path === named && file.schema !== undefined);
  if (byFile?.schema !== undefined) return byFile.schema;
  const wanted = named.endsWith('.json') ? named : `${named}.json`;
  return status.files.find(file => file.schema === wanted)?.schema;
};

/** `fy config schema [name|file]`: the JSON Schema of one kind of file, or the list of schemas. */
export const configSchemaVerb: ShellVerb = async ctx => {
  const named = ctx.invocation.args[0];
  if (named !== undefined && SCHEMA_STEM.test(named) && !daemonUrlPinned(ctx.world.environment)) {
    // A schema this home's daemon published is read straight from the home: no daemon is asked, none is started.
    const body = await publishedSchema(
      ctx,
      `${ctx.world.home}/config`,
      named.endsWith('.json') ? named : `${named}.json`,
    );
    if (body !== undefined) {
      ctx.world.io.out(body.endsWith('\n') ? body : `${body}\n`);
      return EXIT.ok;
    }
  }
  const status = await readStatus(ctx);
  if (named === undefined) {
    const seen = new Map<string, string>();
    for (const file of status.files)
      if (file.schema !== undefined && !seen.has(file.schema)) seen.set(file.schema, file.kind);
    ctx.world.io.out(
      seen.size === 0
        ? 'no configuration file is in effect yet, so no schema is published\n'
        : `${[...seen].map(([schema, kind]) => `${schema.replace(/\.json$/u, '')}  (${kind})`).join('\n')}\n`,
    );
    return EXIT.ok;
  }
  const schema = schemaFileOf(status, named);
  if (schema === undefined) {
    ctx.world.io.err(`no schema ${named}: run \`${binary(ctx)} config schema\` for the list\n`);
    return EXIT.failure;
  }
  const body = await publishedSchema(ctx, status.directory, schema);
  if (body === undefined) {
    ctx.world.io.err(`the daemon has not published ${schema} under ${status.directory}/${SCHEMA_FOLDER} yet\n`);
    return EXIT.failure;
  }
  ctx.world.io.out(body.endsWith('\n') ? body : `${body}\n`);
  return EXIT.ok;
};

/** `fy config show <file>`: one file as the daemon holds it, with its etag. */
export const configShowVerb: ShellVerb = async ctx => {
  const file = ctx.invocation.args[0];
  if (file === undefined) {
    needs(ctx, 'the file', 'show <file>');
    return EXIT.usage;
  }
  const view = await readFile(ctx, file);
  // At a TERMINAL (stdout alone decides; a world that does not say falls back to isTty) a control character in the file is shown, not obeyed;
  // a pipe or a file gets the bytes as they are.
  const atTerminal = outputIsTerminal(ctx.world.io);
  if (on(ctx, 'json')) {
    const json = JSON.stringify(view, null, 2);
    ctx.world.io.out(`${atTerminal ? visibleJson(json) : json}\n`);
    return EXIT.ok;
  }
  const state = view.exists ? (view.state ?? 'ok') : 'does not exist yet — this is the starter a new one begins with';
  const words = atTerminal ? visibleControls : (text: string): string => text;
  ctx.world.io.out(
    `${[`${words(view.absolutePath ?? view.path)} (${state})`, `etag: ${words(view.etag)}`, ...(view.issues ?? []).map(renderIssue), '', words(view.text)].join('\n')}\n`,
  );
  return EXIT.ok;
};

/** `fy config write <file> [--if-match <etag>]`: the text from stdin, through the daemon; refused whole unless it checks. */
export const configWriteVerb: ShellVerb = async ctx => {
  const file = ctx.invocation.args[0];
  if (file === undefined) {
    needs(ctx, 'the file', 'write <file> < text.yaml');
    return EXIT.usage;
  }
  const ifMatch = text(ctx, 'if-match');
  const body = await ctx.world.host.readText('-');
  try {
    const written = PutSchema.parse(
      await ctx.client(KERNEL).call('PUT /v1/config/file', {
        body: { path: file, text: body, ...(ifMatch === undefined ? {} : { etag: ifMatch }) },
      }),
    );
    ctx.world.io.out(`${writtenSentence(written, file, binary(ctx))}\n`);
    // A write that waits for the owner is not in effect: the exit code says so.
    return written.outcome === 'pending' ? EXIT.failure : EXIT.ok;
  } catch (error) {
    const invalid = error instanceof DaemonRefusal ? InvalidBodySchema.safeParse(error.body) : undefined;
    if (invalid?.success !== true) throw error;
    ctx.world.io.err(`${[...invalid.data.issues.map(renderIssue), terminalLine(invalid.data.error)].join('\n')}\n`);
    return EXIT.failure;
  }
};

/**
 * `fy config confirm [file]`: with no file, list what waits (each with its FULL etag and the way on); with one, SHOW what waits
 * and only then ask, No being the default. A yes confirms exactly what was SHOWN: the etag, and (a held REMOVAL has the same etag,
 * "absent", whatever it removes) the sentences and key paths read AGAIN after the answer must be the ones shown, or nothing is
 * confirmed. A race between that second read and the POST remains (a real etag for removals is a daemon change). With no terminal it
 * refuses, unless `--etag <full etag>` equals the etag waiting now (never a prefix; never for a removal).
 */
export const configConfirmVerb: ShellVerb = async ctx => {
  const { pending, issues } = await readStatus(ctx);
  const bin = binary(ctx);
  const file = ctx.invocation.args[0];
  if (ctx.invocation.args.length > 1) {
    ctx.world.io.err(`${bin} config confirm takes one file; nothing was confirmed\n`);
    return EXIT.failure;
  }
  if (file === undefined) {
    ctx.world.io.out(
      `${pending.length === 0 ? 'Nothing is waiting for your confirmation.' : pending.map(item => renderPending(item, bin, true)).join('\n')}\n`,
    );
    return EXIT.ok;
  }
  const held = pending.find(item => item.path === file);
  if (held === undefined) {
    ctx.world.io.err(`${terminalLine(file)} has no change waiting for your confirmation\n`);
    return EXIT.failure;
  }
  const removed = isRemoval(held.etag);
  // A bare "absent" is no etag at all: only the sentences, read again, vouch for it. "absent:<digest>" is a real etag.
  const bareRemoval = held.etag === BARE_REMOVAL_ETAG;
  const again = `run ${bin} config confirm ${terminalLine(held.path)} and read it again`;
  const notes = issues.filter(issue => issue.severity === 'warning' && issue.path === held.path);
  ctx.world.io.out(`${renderToConfirm(held, removed, bin, notes)}\n`);
  const given = text(ctx, 'etag');
  if (given !== undefined) {
    if (bareRemoval) {
      ctx.world.io.err(
        'A removal has no etag of its own: confirm it at a terminal or in Settings › Files; nothing was confirmed\n',
      );
      return EXIT.failure;
    }
    // Exactly the etag waiting now: never a shortened one, never one that moved on.
    if (given !== held.etag) {
      ctx.world.io.err(`--etag is not the etag waiting now, so nothing was confirmed; ${again}\n`);
      return EXIT.failure;
    }
  } else if (ctx.world.io.ask === undefined) {
    ctx.world.io.err(
      bareRemoval
        ? `Nothing was confirmed: there is no terminal to ask on, and a removal has no etag of its own. Confirm it at a terminal or in Settings › Files\n`
        : `Nothing was confirmed: there is no terminal to ask on. After reading the above, confirm exactly this with \`${bin} config confirm ${terminalLine(held.path)} --etag ${terminalLine(held.etag)}\`\n`,
    );
    return EXIT.failure;
  } else {
    const many = held.changes.length > MANY ? ` (ALL ${String(held.changes.length)} loosenings above)` : '';
    const question = removed ? `Confirm the removal${many}? [y/N]` : `Put ALL of the file into effect${many}? [y/N]`;
    const answer = await ctx.world.io.ask(question).catch(() => '');
    if (!/^\s*(y|yes)\s*$/iu.test(answer)) {
      ctx.world.io.err(`Nothing was confirmed: ${terminalLine(held.path)} still waits for your confirmation.\n`);
      return EXIT.failure;
    }
  }
  // Read it AGAIN: the same etag, the same sentences and the same key paths, or nothing is confirmed.
  const now = (await readStatus(ctx)).pending.find(item => item.path === held.path);
  if (now === undefined || shownOf(now) !== shownOf(held)) {
    ctx.world.io.err(`${terminalLine(held.path)} changed after it was shown, so nothing was confirmed; ${again}\n`);
    return EXIT.failure;
  }
  const result = ConfirmSchema.parse(
    await ctx.client(KERNEL).call('POST /v1/config/confirm', { body: { path: held.path, etag: held.etag } }),
  );
  if (!result.confirmed) {
    if (result.reason !== undefined) {
      ctx.world.io.err(`${terminalLine(held.path)}: ${result.reason}\n`);
      return EXIT.failure;
    }
    ctx.world.io.err(`${terminalLine(held.path)} changed after it was shown, so nothing was confirmed; ${again}\n`);
    return EXIT.failure;
  }
  ctx.world.io.out(
    `Confirmed ${terminalLine(held.path)}: ${held.changes.map(terminalLine).join('; ')}. It is saved; what it names takes hold when the daemon or a ferret next reads it: a daemon restart or the next launch may be needed.\n`,
  );
  return EXIT.ok;
};

/**
 * What a discard drops besides the loosening it names: the whole held version goes, so a person's own save (or a hand edit)
 * that waits with it goes too. Said before and after, wherever a discard is offered or done.
 */
const DISCARD_ALSO_DROPS = 'This also drops everything else saved in this file since then.';

/**
 * `fy config discard <file>`: drop the edit waiting for the owner; the file goes back to the version in effect. It shows
 * what it drops and discards exactly the etag it showed: asked y/N at a terminal, and without one only with `--etag`
 * (the etag the person read), so a change that came in between is never dropped unseen.
 */
export const configDiscardVerb: ShellVerb = async ctx => {
  const { pending } = await readStatus(ctx);
  const file = ctx.invocation.args[0];
  const held = pending.find(item => item.path === file);
  if (file === undefined || held === undefined) {
    ctx.world.io.err(`${file ?? 'That file'} has no change waiting for you to discard\n`);
    return EXIT.failure;
  }
  const shown = `${file} waits with: ${held.changes.join('; ')} (etag ${held.etag}). Discarding puts back the version in effect (or removes the file, if no version of it was in effect). ${DISCARD_ALSO_DROPS}`;
  const named = text(ctx, 'etag');
  if (named !== undefined && named !== held.etag) {
    ctx.world.io.err(
      `Nothing was discarded: ${file} changed since etag ${named}. ${shown}\nRead it again (${binary(ctx)} config show ${file}) before you discard.\n`,
    );
    return EXIT.failure;
  }
  if (named === undefined) {
    const prompt = ctx.world.prompt;
    if (!ctx.world.io.isTty || prompt === undefined) {
      ctx.world.io.err(
        `${shown}\nNothing was discarded: there is no terminal to ask. Once you have read it, run ${binary(ctx)} config discard ${file} --etag ${held.etag}\n`,
      );
      return EXIT.failure;
    }
    ctx.world.io.out(`${shown}\n`);
    const answer = (await prompt.ask('Discard it? [y/N]')).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      ctx.world.io.out('Nothing was discarded.\n');
      return EXIT.failure;
    }
  }
  const result = DiscardSchema.parse(
    await ctx.client(KERNEL).call('POST /v1/config/discard', { body: { path: held.path, etag: held.etag } }),
  );
  if (!result.discarded) {
    ctx.world.io.err(`${file} changed again before it could be discarded; run ${binary(ctx)} config discard again\n`);
    return EXIT.failure;
  }
  ctx.world.io.out(
    `Discarded the change to ${file}: ${held.changes.join('; ')}. The version in effect stays (a file that never was in effect is removed), and everything else saved in this file since then is gone too.\n`,
  );
  return EXIT.ok;
};

/** `fy config guide`: the built-in "Set up Ferretry" skill. Needs no daemon. */
export const configGuideVerb: ShellVerb = async ctx => {
  ctx.world.io.out(setUpFerretrySkill(binary(ctx)));
  return EXIT.ok;
};
