import { describe, it } from 'bun:test';
import should from 'should';
import type { SpawnResult } from '@ferretry/kernel/contract';
import {
  type FactCommand,
  type FactCommandResult,
  factCommand,
  HostInstallFacts,
} from '../../daemon/adapters/install-facts.ts';
import { classifyInstallMethod } from '../../contract/index.ts';
import { fakeHost, HOME, STORE } from './host.ts';

/** A command runner that answers from a table and records what it was asked. */
function runner(table: Readonly<Record<string, FactCommandResult | undefined>>, asked: string[] = []): FactCommand {
  return async argv => {
    asked.push(argv.join(' '));
    // The nix features come first on a nix call: the table is keyed by the call without them.
    const keyed = argv[0] === 'nix' && argv[1] === '--extra-experimental-features' ? ['nix', ...argv.slice(3)] : argv;
    return table[keyed.slice(0, 2).join(' ')];
  };
}

describe('the host install facts', () => {
  it('names the nix profile element that holds the daemon, from the launched profile path', async () => {
    const profile = JSON.stringify({ version: 3, elements: { ferretry: { storePaths: [STORE] } } });
    const asked: string[] = [];
    const facts = await new HostInstallFacts(
      fakeHost(),
      runner({ 'nix profile': { code: 0, stdout: profile } }, asked),
    ).facts();
    should(facts).containDeep({
      compiled: true,
      launchedPath: `${HOME}/.nix-profile/bin/fyd`,
      nixProfileElement: 'ferretry',
    });
    should(classifyInstallMethod(facts)).deepEqual({ kind: 'nix-profile', element: 'ferretry' });
    // A store path is never a system package, so dpkg and rpm are not asked.
    should(asked.filter(command => !command.startsWith('readlink '))).deepEqual([
      'nix --extra-experimental-features nix-command flakes profile list --json',
    ]);
  });

  it('carries where the element came from, as a fact, without putting it into the method', async () => {
    const url = 'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview';
    const profile = JSON.stringify({ version: 3, elements: { v5: { storePaths: [STORE], originalUrl: url } } });
    const facts = await new HostInstallFacts(
      fakeHost(),
      runner({ 'nix profile': { code: 0, stdout: profile } }),
    ).facts();
    should(facts).containDeep({ nixProfileElement: 'v5', nixProfileUrl: url });
    should(classifyInstallMethod(facts)).deepEqual({ kind: 'nix-profile', element: 'v5' });
  });

  it('follows the launched link through the bounded readlink, not the file system', async () => {
    const profile = JSON.stringify({ version: 3, elements: { ferretry: { storePaths: [STORE] } } });
    const asked: string[] = [];
    const link = `${HOME}/.nix-profile/bin/fyd`;
    const run: FactCommand = async argv => {
      asked.push(argv.join(' '));
      if (argv[0] === 'readlink')
        return argv[1] === link ? { code: 0, stdout: `${STORE}/bin/fyd\n` } : { code: 1, stdout: '' };
      return { code: 0, stdout: profile };
    };
    const facts = await new HostInstallFacts(fakeHost(), run).facts();
    should(asked).containEql(`readlink ${link}`);
    should(facts.nixProfileElement).equal('ferretry');
  });

  it('answers no element when nix is missing, fails, or prints something else', async () => {
    for (const answer of [undefined, { code: 1, stdout: '' }, { code: 0, stdout: 'not json' }]) {
      const facts = await new HostInstallFacts(fakeHost(), runner({ 'nix profile': answer })).facts();
      should(facts).containDeep({ nixProfileElement: undefined, homeManagerProfile: false });
    }
  });

  it('asks dpkg, then rpm, and names dnf over yum when it is installed', async () => {
    const standalone = { argv0: '/usr/bin/fyd', execPath: '/usr/bin/fyd' };
    const apt = await new HostInstallFacts(
      fakeHost(standalone),
      runner({ 'dpkg -S': { code: 0, stdout: 'fy: /usr/bin/fyd' } }),
    ).facts();
    should(apt.systemPackage).equal('apt');
    const rpm = { 'dpkg -S': { code: 1, stdout: '' }, 'rpm -qf': { code: 0, stdout: 'fy-4.28.0' } };
    should((await new HostInstallFacts(fakeHost(standalone), runner(rpm)).facts()).systemPackage).equal('yum');
    const dnf = fakeHost({ ...standalone, which: name => (name === 'dnf' ? '/usr/bin/dnf' : undefined) });
    should((await new HostInstallFacts(dnf, runner(rpm)).facts()).systemPackage).equal('dnf');
    const none = await new HostInstallFacts(fakeHost(standalone), runner({})).facts();
    should(none.systemPackage).be.undefined();
    const mac = await new HostInstallFacts(fakeHost({ ...standalone, platform: 'darwin' }), runner(rpm)).facts();
    should(mac.systemPackage).be.undefined();
  });

  it('resolves a relative launch against the working directory, and a bare name through PATH', async () => {
    const relative = await new HostInstallFacts(fakeHost({ argv0: './bin/fyd' }), runner({})).facts();
    should(relative.launchedPath).equal('/work/bin/fyd');
    const found = await new HostInstallFacts(
      fakeHost({ argv0: 'fyd', which: () => `${HOME}/.nix-profile/bin/fyd` }),
      runner({}),
    ).facts();
    should(found.launchedPath).equal(`${HOME}/.nix-profile/bin/fyd`);
    const lost = await new HostInstallFacts(fakeHost({ argv0: 'fyd' }), runner({})).facts();
    should(lost.launchedPath).equal(`${STORE}/bin/fyd`);
  });

  it('folds the . and .. segments of a relative launch, so a nix profile reached by ../ is still the nix profile', async () => {
    const profile = JSON.stringify({ version: 3, elements: { ferretry: { storePaths: [STORE] } } });
    const link = '/home/u/.nix-profile/bin/fyd';
    const run: FactCommand = async argv => {
      if (argv[0] === 'readlink')
        return argv[1] === link ? { code: 0, stdout: `${STORE}/bin/fyd\n` } : { code: 1, stdout: '' };
      return { code: 0, stdout: profile };
    };
    const facts = await new HostInstallFacts(
      fakeHost({ argv0: '../.nix-profile/bin/fyd', workingDirectory: '/home/u/x', homeDirectory: '/home/u' }),
      run,
    ).facts();
    should(facts.launchedPath).equal(link);
    should(classifyInstallMethod(facts)).deepEqual({ kind: 'nix-profile', element: 'ferretry' });
    const dotted = await new HostInstallFacts(
      fakeHost({ argv0: './a/./b/../fyd', workingDirectory: '/work//' }),
      runner({}),
    ).facts();
    should(dotted.launchedPath).equal('/work/a/fyd');
  });

  it('answers no fact for a command killed at its timeout, and the code of one that exited by itself', async () => {
    const over = (answer: SpawnResult) =>
      factCommand({
        run: async () => answer,
        runBytes: async () => {
          throw new Error('not used here');
        },
        start: () => {
          throw new Error('not used here');
        },
      });
    should(
      await over({ exitCode: null, signal: 'SIGTERM', stdout: 'late', stderr: '' })(['nix', 'profile']),
    ).be.undefined();
    should(await over({ exitCode: 3, signal: null, stdout: 'out', stderr: '' })(['nix', 'profile'])).eql({
      code: 3,
      stdout: 'out',
    });
  });

  it('calls a source run a development build', async () => {
    const facts = await new HostInstallFacts(
      fakeHost({ main: '/work/packages/daemon/bin/fyd.ts' }),
      runner({}),
    ).facts();
    should(facts.compiled).be.false();
  });
});
