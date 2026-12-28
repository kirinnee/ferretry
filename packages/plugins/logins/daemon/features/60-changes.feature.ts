import { SecretNameSchema } from '@ferretry/core-vault/contract';
import { milliseconds } from '@ferretry/std';
import type { LoginId } from '../../contract/index.ts';
import { LOGINS_CONFIG, LoginChanged, LoginsBudget, LoginsUsedBy } from '../../contract/index.ts';
import { sweepCodexSizes } from '../lib/changes/codex-size-sweep.ts';
import { loginChangesPort } from '../lib/changes/port.ts';
import { LoginChangeService } from '../lib/changes/service.ts';
import { changeRoutes } from '../lib/routes/changes.ts';
import { type LoginsFeature, built } from './types.ts';

/** How often the stored Codex Pro sizes are looked at against the plan word last read. */
const CODEX_SIZE_SWEEP_INTERVAL_MS = 5 * 60_000;
/** The kernel job that removes a Pro size when another plan word was read. */
export const CODEX_SIZE_SWEEP_JOB = 'logins.codex-size-sweep';

/**
 * LOGIN CHANGES: Logins OWNS its change routes: add, sign out, disable, enable, label, remove. A change edits this plugin's own
 * `config/logins/<id>.yaml` through the kernel's config write port, so the one writer's rules hold (a raw secret
 * refused, the last good version kept, a loosening held for the owner). The routes and the `loginChanges` port share ONE
 * service, so a change staged either way has the same refusals, the same held review and the same events.
 */
export default {
  id: 'changes',
  register: f => {
    const { kernel, needs, hooks, files, late, uses } = f;
    const { clock, config, events, log } = kernel;
    const changes: LoginChangeService = new LoginChangeService({
      files,
      etag: id => config.etag(LOGINS_CONFIG, id),
      presets: async () => Object.values(await built(late.presets, 'presets').presets()),
      machineName: () => 'this machine',
      // Which runtimes use a login is Runtimes' to say. No provider (Runtimes off) is an answer too: unknown, and a
      // removal fails closed on it.
      usedBy: async id => {
        const users = hooks.provider(LoginsUsedBy, 'runtimes');
        if (users === 'unavailable') throw new Error('nothing answers which runtimes use a login');
        return await users.of(id);
      },
      newKeys: {
        add: async (name, value) => {
          if (needs.vault.putNew === undefined) throw new Error('this secret store takes no new key from a login');
          return await needs.vault.putNew(SecretNameSchema.parse(name), value);
        },
        takeBack: async name => (await needs.vault.takeBackNew?.(SecretNameSchema.parse(name))) === true,
      },
      savedKey: async name =>
        (await needs.vault.names()).some(secret => secret.scope === undefined && String(secret.name) === name),
      runtimesAfter: async change => {
        const users = hooks.provider(LoginsUsedBy, 'runtimes');
        return users === 'unavailable' ? undefined : await users.after?.(change);
      },
      view: id => built(late.view, 'login view')(id as LoginId),
      signOut: id => built(late.credentials, 'credentials service').signOut(id),
      // The owner's reviewed change: made to both versions of a login with an edit held, so it never puts another
      // caller's held edit (a raised budget) into effect.
      write: (id, patch, ifMatch) => config.writeAsCaller(LOGINS_CONFIG, id, { patch }, { ifMatch }),
      // A removal that the kernel would hold is refused instead: a held removal would leave the login in effect and be
      // put through later by a path that does not ask what uses it.
      // Taking back one's own fresh add asks nobody; the config layer checks that the file is still that one.
      remove: async (id, ifMatch, takenBackBy) => {
        const outcome = await config.remove(LOGINS_CONFIG, id, {
          ifMatch,
          refuseIfHeld: true,
          ...(takenBackBy === undefined ? {} : { takesBack: true }),
        });
        if (takenBackBy !== undefined && outcome.kind === 'written')
          log.info(`logins/${id}.yaml: taken back by ${takenBackBy}, who had just added it`);
        return outcome;
      },
      absent: id => config.fileState(LOGINS_CONFIG, id).state === 'absent',
      // Fails closed: a budget Usage cannot answer for, and ferrets nobody can list, count.
      countedOn: async id => {
        const budgets = hooks.provider(LoginsBudget, 'usage');
        if (budgets === 'unavailable' || budgets.names?.(id) !== false) return true;
        const ferrets = await uses.ferrets.current()?.list();
        return ferrets === undefined || ferrets.some(ferret => ferret.login === id && ferret.state !== 'stopped');
      },
      changed: (loginId, change) => {
        events.publish(LoginChanged, { loginId: loginId as LoginId, change });
      },
      now: () => clock.nowMs(),
      mintId: () => String(kernel.ids.mint('change')),
    });
    config.watchState(LOGINS_CONFIG, ({ name, state, etag }) => {
      if (name !== undefined) changes.moved(name, etag, state === 'absent');
    });
    // A Codex Pro size goes when ANOTHER plan word is really read (one key of the person's own file, its etag; theirs wins).
    kernel.jobs.add({
      id: CODEX_SIZE_SWEEP_JOB,
      schedule: { every: milliseconds(CODEX_SIZE_SWEEP_INTERVAL_MS) },
      lane: 'worker',
      run: async () => {
        const cleared = await sweepCodexSizes({
          logins: async () => (await built(late.credentials, 'credentials service').list({ settled: true })).logins,
          state: id => config.fileState(LOGINS_CONFIG, id).state,
          etag: id => config.etag(LOGINS_CONFIG, id),
          clear: async (id, ifMatch) =>
            (await config.write(LOGINS_CONFIG, id, { patch: { codexProSize: undefined } }, { ifMatch })).kind ===
            'written'
              ? 'written'
              : 'refused',
        });
        for (const id of cleared) log.info(`logins/${id}.yaml: the Pro size is gone, another plan was read`);
      },
    });
    return {
      routes: changeRoutes(changes),
      provides: {
        loginChanges: loginChangesPort({
          stage: (change, options) => changes.stage(change, options),
          apply: (id, door) => changes.apply(id, door),
          discard: id => changes.discard(id),
        }),
      },
    };
  },
} satisfies LoginsFeature;
