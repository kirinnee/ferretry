/**
 * THE OWNER'S DEFAULT LINES (`account-defaults.ts`): a line is refused when it could never be used, a rename or merge moves
 * the lines in the same act, a file that does not check is not written over, and every line the daemon cannot use is said
 * in a warning that names the fix.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import type { AccountDefaultsFile } from '../../../contract/routes/index.ts';
import {
  AccountDefaultNotUsable,
  AccountDefaults,
  AccountDefaultsFileBroken,
  DockerSignInUnsupported,
  AccountSwitchIsNever,
  AccountSwitchUnknown,
  AccountSwitchNeedsRule,
  type AccountDefaultsWriter,
  DEFAULTS_PATH,
  type SwitchRulePort,
} from '../../../daemon/lib/account-defaults.ts';
import type { ProjectInfo } from '../../../daemon/lib/sign-in-context.ts';
import { list } from '../../support/app/accounts-fixtures.ts';

const PROJECT_A = '0b4cbd4a-6f1c-4d3c-9d55-2a3f5f1c9e01' as ProjectInfo['id'];
const PROJECT_B = '0b4cbd4a-6f1c-4d3c-9d55-2a3f5f1c9e02' as ProjectInfo['id'];
const PROJECT_C = '0b4cbd4a-6f1c-4d3c-9d55-2a3f5f1c9e03' as ProjectInfo['id'];

/** The kernel's config write, as a held file: `amend` applies the edit and remembers how it was asked to. */
function world(options: { file?: AccountDefaultsFile; broken?: boolean; projects?: readonly ProjectInfo[] } = {}) {
  const state = { file: options.file ?? ({} as AccountDefaultsFile), asked: [] as string[], reads: 0 };
  const writer: AccountDefaultsWriter = {
    amend: async (edit, broken) => {
      state.asked.push(broken);
      if (options.broken === true && broken === 'refuse')
        throw new AccountDefaultsFileBroken([{ path: DEFAULTS_PATH, severity: 'error', message: 'not a map' }]);
      if (options.broken === true) throw new Error('the file does not check');
      state.file = edit(state.file);
    },
  };
  const defaults = new AccountDefaults({
    inEffect: () => {
      state.reads += 1;
      return state.file;
    },
    writer,
    listing: async () => list(),
    ...(options.projects === undefined ? {} : { projects: async () => options.projects as readonly ProjectInfo[] }),
  });
  return { defaults, state };
}

describe('setting a default line', () => {
  it('writes a line for an account that signs in on that key, and answers the lines now in effect', async () => {
    const { defaults, state } = world();

    const written = await defaults.set({ scope: 'sites', key: 'github.com' }, 'GITHUB');

    should(written).eql({ sites: { 'github.com': 'GITHUB' } });
    should(state.asked).eql(['refuse']);
  });

  it('refuses an account with no sign-in on the key, an account that does not exist, and writes nothing', async () => {
    const { defaults, state } = world();

    const noSignIn = await defaults
      .set({ scope: 'sites', key: 'vercel.com' }, 'GITHUB')
      .catch((error: unknown) => error);
    const missing = await defaults.set({ scope: 'sites', key: 'github.com' }, 'GONE').catch((error: unknown) => error);

    should(noSignIn).be.instanceOf(AccountDefaultNotUsable);
    should((noSignIn as Error).message).equal(
      'GITHUB has no sign-in on vercel.com, so it cannot be its default; add that sign-in first',
    );
    should(missing).be.instanceOf(AccountDefaultNotUsable);
    should(state.asked).eql([]);
  });

  it('accepts a host a site is only FOR (its match list), and removes a line without asking whether it is usable', async () => {
    const { defaults } = world({ file: { sites: { 'github.com': 'GITHUB' } } });

    should(await defaults.set({ scope: 'sites', key: 'app.vercel.com' }, 'VERCEL')).eql({
      sites: { 'github.com': 'GITHUB', 'app.vercel.com': 'VERCEL' },
    });
    should(await defaults.set({ scope: 'sites', key: 'github.com' }, null)).eql({
      sites: { 'app.vercel.com': 'VERCEL' },
    });
  });

  it('is refused, naming the file, when the file does not check', async () => {
    const { defaults } = world({ broken: true });

    const refused = await defaults
      .set({ scope: 'sites', key: 'github.com' }, 'GITHUB')
      .catch((error: unknown) => error);

    should(refused).be.instanceOf(AccountDefaultsFileBroken);
    should((refused as Error).message).equal('accounts.yaml does not check, so it was not changed; fix it first');
    should((refused as AccountDefaultsFileBroken).issues).have.length(1);
  });
});

describe('the lines in effect', () => {
  it('are what the owner confirmed', async () => {
    const { defaults } = world({ file: { sites: { 'github.com': 'GITHUB' } } });

    should(await defaults.current()).eql({ sites: { 'github.com': 'GITHUB' } });
  });

  it('are none when the file has nothing in effect, or cannot be read, so a card is never lost to it', async () => {
    const empty = new AccountDefaults({
      inEffect: () => undefined,
      writer: { amend: async () => undefined },
      listing: async () => list(),
    });
    const unreadable = new AccountDefaults({
      inEffect: () => {
        throw new Error('the config port is down');
      },
      writer: { amend: async () => undefined },
      listing: async () => list(),
    });

    should(await empty.current()).eql({});
    should(await unreadable.current()).eql({});
  });
});

describe('following an account act', () => {
  const file: AccountDefaultsFile = { sites: { 'github.com': 'GITHUB' } };

  it('moves the lines in the same act, and corrects only what is in effect when the file does not check', async () => {
    const { defaults, state } = world({ file });

    await defaults.repoint([{ kind: 'rename', from: 'GITHUB', to: 'GH' }]);

    should(state.file).eql({ sites: { 'github.com': 'GH' } });
    should(state.asked).eql(['record']);
  });

  it('throws the failure on to the account act, and says it in the warnings until a later change follows', async () => {
    const { defaults, state } = world({ file, broken: true });

    await should(defaults.repoint([{ kind: 'remove', handle: 'GITHUB' }])).be.rejectedWith('the file does not check');
    const warned = await defaults.warnings(list());

    should(warned.map(issue => issue.message)).eql([
      'the last account change could not be followed in accounts.yaml (the file does not check); a line may name an account that is gone or was replaced',
    ]);
    should(warned[0]).match({ path: 'accounts.yaml', severity: 'warning' });
    should(state.asked).eql(['record']);

    const healed = world({ file });
    await healed.defaults.repoint([]);
    should(await healed.defaults.warnings(list())).eql([]);
  });

  it('says a failure that is not an Error by its text', async () => {
    const defaults = new AccountDefaults({
      inEffect: () => file,
      writer: { amend: async () => Promise.reject('disk full') },
      listing: async () => list(),
    });

    await defaults.repoint([]).catch(() => undefined);

    should((await defaults.warnings(list()))[0]?.message).containEql('(disk full)');
  });
});

describe('the warnings for a line the daemon cannot use', () => {
  const projects: readonly ProjectInfo[] = [
    { id: PROJECT_A, name: 'ferretry' },
    { id: PROJECT_B, name: 'twin' },
    { id: PROJECT_C, name: 'twin' },
  ];

  it('says nothing for lines that all work, or for a file with no lines', async () => {
    const good = world({
      file: {
        sites: { 'github.com': 'GITHUB', 'app.vercel.com': 'VERCEL' },
        projects: { [PROJECT_A]: { 'github.com': 'GITHUB' }, ferretry: { 'github.com': 'GITHUB_WORK' } },
      },
      projects,
    });

    should(await good.defaults.warnings(list())).eql([]);
    should(await world().defaults.warnings(list())).eql([]);
    should(
      await new AccountDefaults({
        inEffect: () => undefined,
        writer: { amend: async () => undefined },
        listing: async () => list(),
      }).warnings(list()),
    ).eql([]);
  });

  it('says a line names an account that is not one, and how to fix it', async () => {
    const { defaults } = world({ file: { sites: { 'github.com': 'GONE' } } });

    const [issue] = await defaults.warnings(list());

    should(issue).eql({
      path: 'accounts.yaml',
      severity: 'warning',
      message: 'github.com in every session on this machine: GONE is not an account; this line is ignored',
      fix: 'name an account that exists (`fy account ls`), or remove the line',
    });
  });

  it('says a line names an account with no sign-in on its key', async () => {
    const { defaults } = world({ file: { sites: { 'vercel.com': 'GITHUB' } } });

    const [issue] = await defaults.warnings(list());

    should(issue?.message).equal(
      'vercel.com in every session on this machine: GITHUB has no sign-in on vercel.com; this line is ignored',
    );
    should(issue?.fix).equal('add that sign-in to GITHUB, or point the line at an account that signs in there');
  });

  it('says a project line names no project, or more than one, but takes one named by its id or its only name', async () => {
    const { defaults } = world({
      file: {
        projects: {
          nowhere: { 'github.com': 'GITHUB' },
          twin: { 'github.com': 'GITHUB' },
          [PROJECT_C]: { 'github.com': 'GITHUB' },
          ferretry: { 'github.com': 'GITHUB' },
        },
      },
      projects,
    });

    const warned = await defaults.warnings(list());

    should(warned.map(issue => issue.message)).eql([
      'github.com in project nowhere: no project is named nowhere; this line is ignored',
      'github.com in project twin: more than one project is named twin; this line is ignored',
    ]);
    should(warned.map(issue => issue.fix)).eql([
      'name a project by its id or its exact name',
      'name the project by its id instead',
    ]);
  });

  it('judges no project when the registry of projects is not offered', async () => {
    const { defaults } = world({ file: { projects: { nowhere: { 'github.com': 'GITHUB' } } } });

    should(await defaults.warnings(list())).eql([]);
  });

  it('puts the unfollowed-change warning before the line warnings', async () => {
    const { defaults } = world({ file: { sites: { 'github.com': 'GONE' } }, broken: true });
    await defaults.repoint([]).catch(() => undefined);

    const warned = await defaults.warnings(list());

    should(warned).have.length(2);
    should(warned[0]?.message).startWith('the last account change could not be followed');
    should(warned[1]?.message).containEql('GONE is not an account');
  });
});

describe('the switch reads the account’s rule (W1-12)', () => {
  type RuleState = ReturnType<SwitchRulePort['state']>;
  const ruled = (state: RuleState, file: AccountDefaultsFile = {}) => {
    const { defaults, state: held } = world({ file });
    const ended: string[] = [];
    defaults.bindRules({
      state: () => state,
      retire: async account => void ended.push(account),
    });
    return { defaults, held, ended };
  };

  it('reads Use automatically from a rule in force, and Ask first with no rule', async () => {
    should(await ruled({ kind: 'auto', codes: false }).defaults.switchOf('GITHUB')).equal('auto');
    should(await ruled(undefined).defaults.switchOf('GITHUB')).equal('ask-first');
  });

  it('lets the owner’s own Never beat a rule, and Ask first beat it too (a file edited by hand fails closed)', async () => {
    should(
      await ruled({ kind: 'auto', codes: false }, { switches: { GITHUB: 'never' } }).defaults.switchOf('GITHUB'),
    ).equal('never');
    should(
      await ruled({ kind: 'auto', codes: false }, { switches: { GITHUB: 'ask-first' } }).defaults.switchOf('GITHUB'),
    ).equal('ask-first');
  });

  it('reads a paused rule as Ask first and says why, even beside an old always-use line', async () => {
    const { defaults } = ruled(
      { kind: 'paused', because: 'factor-changed' },
      { sites: { 'github.com': 'GITHUB' }, switches: { GITHUB: 'auto' } },
    );
    should(await defaults.switchOf('GITHUB')).equal('ask-first');
    const view = await defaults.switches();
    should(view.switches['GITHUB']).equal('ask-first');
    should(view.paused?.['GITHUB']).startWith('Paused: ');
  });

  it('refuses a bare write of Use automatically, and ends the rule BEFORE it writes Ask first or Never', async () => {
    const { defaults, held, ended } = ruled({ kind: 'auto', codes: false });
    should(await defaults.setSwitch('GITHUB', 'auto').catch((error: unknown) => error)).be.instanceOf(
      AccountSwitchNeedsRule,
    );
    should(held.asked).eql([]);
    await defaults.setSwitch('GITHUB', 'never');
    should(ended).eql(['GITHUB']);
    should(held.file).eql({ switches: { GITHUB: 'never' } });
  });

  it('writes nothing when the rule cannot be ended, so the switch still reads what it did', async () => {
    const { defaults, state: held } = world();
    defaults.bindRules({
      state: () => ({ kind: 'auto', codes: false }),
      retire: async () => Promise.reject(new Error('the rules file cannot be written')),
    });
    await defaults.setSwitch('GITHUB', 'never').catch(() => undefined);
    should(held.asked).eql([]);
    should(await defaults.switchOf('GITHUB')).equal('auto');
  });

  it('stages Use automatically: refuses Never and WRITES NOTHING (the stage proves nothing yet)', async () => {
    const never = world({ file: { switches: { GITHUB: 'never' } } });
    should(await never.defaults.prepareAuto('GITHUB').catch((error: unknown) => error)).be.instanceOf(
      AccountSwitchIsNever,
    );
    const ask = world({ file: { switches: { GITHUB: 'ask-first' } } });
    await ask.defaults.prepareAuto('GITHUB');
    should(ask.state.asked).eql([]);
    should(ask.state.file).eql({ switches: { GITHUB: 'ask-first' } });
  });

  it('settles at the commit, after the proof: drops an Ask first entry, refuses Never, and rejects when it cannot write', async () => {
    const ask = world({ file: { switches: { GITHUB: 'ask-first' } } });
    await ask.defaults.settleAuto('GITHUB');
    should(ask.state.file).eql({});
    const never = world({ file: { switches: { GITHUB: 'never' } } });
    should(await never.defaults.settleAuto('GITHUB').catch((error: unknown) => error)).be.instanceOf(
      AccountSwitchIsNever,
    );
    const broken = world({ file: { switches: { GITHUB: 'ask-first' } }, broken: true });
    should(await broken.defaults.settleAuto('GITHUB').catch((error: unknown) => error)).be.instanceOf(Error);
  });

  it('reads a bare auto entry with no rule as Ask first, and says what turns it on', async () => {
    const { defaults } = ruled(undefined, { switches: { GITHUB: 'auto' } });
    should(await defaults.switchOf('GITHUB')).equal('ask-first');
    const view = await defaults.switches();
    should(view.switches['GITHUB']).equal('ask-first');
    should(view.paused?.['GITHUB']).containEql('needs your passkey');
  });

  it('ends the rule of an account the file turns down, so deleting the entry later reads Ask first with no rule', async () => {
    const { defaults, state: held } = world({ file: { switches: { GITHUB: 'never' } } });
    let rule: RuleState = { kind: 'auto', codes: false };
    defaults.bindRules({
      state: () => rule,
      retire: async () => {
        rule = undefined;
      },
    });
    await defaults.retireTurnedDown();
    should(rule).be.undefined();
    // A ferret's config_write removes the entry: the judge sees never -> ask-first, no loosening, and nothing is held.
    held.file = {};
    await defaults.retireTurnedDown();
    should(await defaults.switchOf('GITHUB')).equal('ask-first');
  });

  it('keeps an account noted until its rule has ended, even if the entry is removed before the retire could write', async () => {
    const { defaults, state: held } = world({ file: { switches: { GITHUB: 'ask-first' } } });
    let rule: RuleState = { kind: 'auto', codes: false };
    let broken = true;
    defaults.bindRules({
      state: () => rule,
      retire: async () => {
        if (broken) throw new Error('the rules file cannot be written');
        rule = undefined;
      },
    });
    should(await defaults.retireTurnedDown().catch((error: unknown) => error)).be.instanceOf(Error);
    // The rule is still on disk, and the file now has no entry for the account: the switch must not read Use automatically.
    held.file = {};
    broken = false;
    await defaults.retireTurnedDown();
    should(rule).be.undefined();
    should(await defaults.switchOf('GITHUB')).equal('ask-first');
  });

  it('ends a paused rule left behind when the same value is chosen again, writing nothing to the file', async () => {
    const { defaults, held, ended } = ruled({ kind: 'paused', because: 'unused' });
    await defaults.endRule('GITHUB');
    should(ended).eql(['GITHUB']);
    should(held.asked).eql([]);
    should(await defaults.endRule('NOPE').catch((error: unknown) => error)).be.instanceOf(AccountSwitchUnknown);
  });

  it('does not end the rule of an account the file does not turn down', async () => {
    const { defaults, ended } = ruled({ kind: 'auto', codes: false }, { switches: { GITLAB: 'never' } });
    await defaults.retireTurnedDown();
    should(ended).eql(['GITLAB']);
    should(await defaults.switchOf('GITHUB')).equal('auto');
  });
});

describe('the switch in effect for one account (what the just-in-time matcher consults)', () => {
  it('answers the owner entry, and Ask first for an account with no entry', async () => {
    const { defaults } = world({ file: { switches: { GITHUB: 'never', GITLAB: 'auto' } } });

    should(await defaults.switchOf('GITHUB' as never)).equal('never');
    // A bare `auto` entry is no rule (W1-12): it reads Ask first until a rule in force says otherwise.
    should(await defaults.switchOf('GITLAB' as never)).equal('ask-first');
    should(await defaults.switchOf('VERCEL' as never)).equal('ask-first');

    defaults.bindRules({ state: () => ({ kind: 'auto', codes: false }), retire: async () => undefined });
    should(await defaults.switchOf('GITLAB' as never)).equal('auto');
    should(await defaults.switchOf('GITHUB' as never)).equal('never');
  });

  it('is Ask first, never a throw, when the file in effect cannot be read', async () => {
    const defaults = new AccountDefaults({
      inEffect: () => {
        throw new Error('the file does not check');
      },
      writer: { amend: async () => undefined },
      listing: async () => list(),
    });

    should(await defaults.switchOf('GITHUB' as never)).equal('ask-first');
  });
});

describe('the switches listing when the file in effect cannot be read', () => {
  it('still lists every account as Ask first, with no paused note, rather than losing the listing', async () => {
    const defaults = new AccountDefaults({
      inEffect: () => {
        throw new Error('the file does not check');
      },
      writer: { amend: async () => undefined },
      listing: async () => list(),
    });

    const view = await defaults.switches();

    should(Object.values(view.switches).every(entry => entry === 'ask-first')).equal(true);
    should(view.paused).equal(undefined);
  });
});

describe('whether an account rule is in force right now (the fill path reads it synchronously)', () => {
  const ruled = (kind: 'auto' | 'paused' | undefined, switches?: AccountDefaultsFile['switches']) => {
    const { defaults } = world({ file: (switches === undefined ? {} : { switches }) as AccountDefaultsFile });
    defaults.bindRules({
      state: () =>
        kind === undefined ? undefined : kind === 'auto' ? { kind, codes: false } : { kind, because: {} as never },
      retire: async () => undefined,
    });
    return defaults;
  };

  it('is in force only with an active rule and no Ask first or Never entry', () => {
    should(ruled('auto').ruleInForce('GITHUB')).equal(true);
    should(ruled('paused').ruleInForce('GITHUB')).equal(false);
    should(ruled(undefined).ruleInForce('GITHUB')).equal(false);
    should(ruled('auto', { GITHUB: 'ask-first' } as never).ruleInForce('GITHUB')).equal(false);
    should(ruled('auto', { GITHUB: 'never' } as never).ruleInForce('GITHUB')).equal(false);
  });

  it('is not in force when the rules cannot be read', () => {
    const { defaults } = world();
    defaults.bindRules({
      state: () => {
        throw new Error('the rules file does not check');
      },
      retire: async () => undefined,
    });
    should(defaults.ruleInForce('GITHUB')).equal(false);
  });
});

describe('docker sign-in (W3-3a2)', () => {
  const over = (state: 'on' | 'off' | 'linux-only', file: AccountDefaultsFile = {}) => {
    const w = { file, asked: [] as string[] };
    const writer: AccountDefaultsWriter = {
      amend: async (edit, broken) => {
        w.asked.push(broken);
        w.file = edit(w.file);
      },
    };
    const defaults = new AccountDefaults({
      inEffect: () => w.file,
      dockerSignIn: () => state,
      dockerProgram: async () => ({ found: true as const, path: '/usr/bin/docker' }),
      writer,
      listing: async () => list(),
    });
    return { defaults, w };
  };
  it('should read off with no line, and with no reader wired', async () => {
    should(await over('off').defaults.dockerSignInView()).deepEqual({
      enabled: false,
      supported: true,
      program: { found: true, path: '/usr/bin/docker' },
    });
    const bare = new AccountDefaults({
      inEffect: () => ({}),
      writer: { amend: async () => {} },
      listing: async () => list(),
    });
    should(await bare.dockerSignInView()).deepEqual({
      enabled: false,
      supported: true,
      program: { found: false, why: 'No docker was found in a trusted place on this machine.' },
    });
  });
  it('should say it is unsupported off Linux, and refuse to turn it on there', async () => {
    const { defaults, w } = over('linux-only');
    should(await defaults.dockerSignInView()).have.properties({ enabled: false, supported: false });
    await defaults.setDockerSignIn(true).then(
      () => should.fail('turned on', 'refused', 'macOS'),
      error => should(error).be.instanceOf(DockerSignInUnsupported),
    );
    should(w.file.dockerSignIn).equal(undefined);
  });
  it('should write the line, true to turn on and an explicit false to turn off, through the owner’s writer', async () => {
    const { defaults, w } = over('on', { dockerSignIn: true });
    await defaults.setDockerSignIn(false);
    should(w.file.dockerSignIn).equal(false);
    should(w.asked).deepEqual(['refuse']);
  });
  it('should let a turn-off through even where it is unsupported (a tightening is never refused)', async () => {
    const { defaults, w } = over('linux-only', { dockerSignIn: true });
    await defaults.setDockerSignIn(false);
    should(w.file.dockerSignIn).equal(false);
  });
});
