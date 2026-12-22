/**
 * `fy daemon simple [on|off]`: simple mode, one switch that turns every plugin off but the core and the chat set
 * (docs/code-plugins.md "Simple mode"). It edits one key, `simple:`, of `config/plugins.yaml` through the daemon's
 * configuration routes, the way Settings › Plugins does. Turning it ON tightens and is in effect at once; turning it
 * OFF loosens, so the daemon holds the edit for the owner's confirmation. The daemon picks its plugins at boot, so a
 * write is followed by `fy daemon restart` (ferrets keep running) unless `--no-restart`.
 */
import { simpleModeOf, simpleModePlan, switchedSimpleText, waitingInTerminal } from '@ferretry/kernel/contract';
import { daemonUrlPinned } from '../address.ts';
import { inPane, PERSON_ONLY_REFUSAL } from '../credential.ts';
import { EXIT, ShellError } from '../errors.ts';
import type { ShellContext, ShellVerb } from '../shell-context.ts';
import { KERNEL, PutSchema, readFile, waitingSentences, writtenSentence } from './config.ts';

const PLUGINS_FILE = 'plugins.yaml';

/** What turning simple mode on does to this daemon: the running plugins that go off and the ones that stay (the Settings confirm shows the same). */
async function planOf(ctx: ShellContext) {
  const inventory = await (await ctx.deps()).inventory.current();
  return simpleModePlan(
    ctx.world.registry.plugins.map(entry => ({
      id: entry.id,
      title: entry.facts.title,
      core: entry.facts.core,
      ...(entry.facts.chatSet === true ? { chatSet: true } : {}),
      on: inventory.plugins.find(held => held.id === entry.id)?.on === true,
    })),
  );
}

/** What the daemon runs now: are any plugins outside the core and the chat set on? */
const othersRunning = async (ctx: ShellContext): Promise<boolean> => (await planOf(ctx)).goesOff.length > 0;

const titles = (list: readonly { readonly title: string }[]): string => list.map(entry => entry.title).join(', ');

export const daemonSimple: ShellVerb = async ctx => {
  const { io, identity } = ctx.world;
  const binary = identity.binary;
  const given = ctx.invocation.args[0];
  if (given !== undefined && given !== 'on' && given !== 'off')
    throw new ShellError(`usage: ${binary} daemon simple [on|off]`, EXIT.usage);
  // A ferret's pane may not turn simple mode on or off, nor restart the daemon through this verb: refused before anything is read.
  if (given !== undefined && inPane(ctx.world.environment)) throw new ShellError(PERSON_ONLY_REFUSAL, EXIT.failure);
  const file = await readFile(ctx, PLUGINS_FILE);
  if (given === undefined) {
    const on = simpleModeOf(file.text) === true;
    const behind = on ? await othersRunning(ctx) : false;
    // A pending file's text is the WAITING one, not what is in effect: say that instead of what the text reads.
    if (file.state === 'pending') {
      io.out(
        `simple mode  waiting: ${waitingInTerminal({ file: PLUGINS_FILE, binary, sentences: await waitingSentences(ctx, PLUGINS_FILE) })}\n`,
      );
      return EXIT.ok;
    }
    io.out(
      `simple mode  ${on ? 'on' : 'off'}${behind ? ' (written; the daemon has not restarted yet)' : ''}\n${on ? 'Only the core and the chat set run.' : 'Every plugin you have on runs.'}\n`,
    );
    return EXIT.ok;
  }
  // The list first, so the person sees what goes off before anything is written (the Settings confirm shows the same).
  if (given === 'on') {
    const plan = await planOf(ctx);
    io.out(
      `Simple mode turns off ${String(plan.goesOff.length)} running plugin${plan.goesOff.length === 1 ? '' : 's'}: ${plan.goesOff.length === 0 ? 'none' : titles(plan.goesOff)}.\nIt keeps: ${titles(plan.stays)}.\n`,
    );
  }
  const edit = switchedSimpleText(file.text, given);
  if (edit.kind === 'unreadable')
    throw new ShellError(
      `config/${PLUGINS_FILE} cannot be read as it is; fix it first (\`${binary} config show ${PLUGINS_FILE}\`, then \`${binary} config check\`)`,
    );
  if (edit.kind === 'text') {
    const written = PutSchema.parse(
      await ctx.client(KERNEL).call('PUT /v1/config/file', {
        body: { path: PLUGINS_FILE, text: edit.text, etag: file.etag },
      }),
    );
    if (written.outcome === 'pending') {
      io.out(
        `${writtenSentence(written, PLUGINS_FILE, binary, file.state === 'pending')}\n  Once you confirm it, simple mode is ${given} on the next daemon restart: \`${binary} daemon restart\`\n`,
      );
      // Not in effect: the exit code says so, and the daemon is not restarted for it.
      return EXIT.failure;
    }
  } else if (file.state === 'pending') {
    // The file already says so because that change WAITS for the owner: nothing is in effect, so say it, and never
    // restart the daemon for a change that has not been confirmed.
    io.out(
      `Simple mode ${given} is not in effect: ${waitingInTerminal({ file: PLUGINS_FILE, binary, sentences: await waitingSentences(ctx, PLUGINS_FILE) })}\n`,
    );
    return EXIT.failure;
  } else if (given === 'off' || !(await othersRunning(ctx))) {
    io.out(`Simple mode is already ${given}.\n`);
    return EXIT.ok;
  }
  io.out(
    given === 'on'
      ? 'Simple mode is on: only the core and the chat set run.\n'
      : 'Simple mode is off: your plugins run again.\n',
  );
  // `--no-restart` parses as `restart: false` (argv.ts). A pinned `FY_URL` names a daemon this `fy` does not control.
  if (ctx.invocation.options.restart === false || daemonUrlPinned(ctx.world.environment)) {
    io.out(`It takes effect when the daemon restarts: \`${binary} daemon restart\`\n`);
    return EXIT.ok;
  }
  io.out('Restarting the daemon so it takes effect.\n');
  return ctx.runVerb(['daemon', 'restart']);
};
