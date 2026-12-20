import type { FencedPath, FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { LaunchRefusal, materializeSkills, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ACP_HOME_ENV } from '../../contract/harness-entry.ts';

export function registryAcpHomes(kernel: Pick<KernelPorts, 'roots'>, key: string) {
  const resolve = (root: RootHandle, relative: string): FencedPath => {
    const found = root.resolve(relative);
    if (!found.ok) throw new LaunchRefusal('The private ACP harness home could not be placed');
    return found.value;
  };
  const root = (ferret: FerretId) => kernel.roots.root('agent-homes', { ferret, subfolder: `${key}/${ferret}` });
  const homeFor = async (ferret: FerretId) => resolve(root(ferret), '');
  return {
    homeFor,
    async prepareHome(spec: LaunchSpec) {
      if (spec.home !== (await homeFor(spec.ferret)))
        throw new LaunchRefusal('The launch home is not this ACP ferret’s private home');
      const all = kernel.roots.root('agent-homes');
      await all.ensurePrivateDirectory(resolve(all, key));
      await all.ensurePrivateDirectory(resolve(all, `${key}/${spec.ferret}`));
      const home = root(spec.ferret);
      for (const folder of Object.values(ACP_HOME_ENV).filter(folder => folder !== '.'))
        await home.ensurePrivateDirectory(resolve(home, folder));
      await materializeSkills(home, spec.parts, []);
      const instruction = resolve(home, 'AGENTS.md');
      const text = [
        ...spec.instructions.map(item => item.text),
        ...spec.parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : [])),
      ].join('\n\n');
      await home.writeText(instruction, `${text}\n`, { mode: 0o600 });
      return { files: [instruction], args: [] };
    },
  };
}
