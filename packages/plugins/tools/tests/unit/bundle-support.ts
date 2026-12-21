import type { RegistryPart } from '@ferretry/plugin-registry/contract';
import { toolBundleProvider } from '../../daemon/lib/bundle/provider.ts';
import { bundleContents } from '../../daemon/lib/bundle/contents.ts';
import type { ChangeProject } from '../../daemon/lib/project-change.ts';
import { ID_A, PROJECTS, manifest, skill, world } from './support.ts';

export const target = { scope: 'project', projectRoot: PROJECTS[0]!.path, harness: 'claude' } as const;
export const bundle = () => ({
  tools: ['aws', 'cloud'].map(name => ({ manifest: manifest({ name }), skill: skill(), as: 'work' })),
});
export const part = (payload = bundle()): RegistryPart => ({ id: 'tools', kind: 'tool', name: 'Cloud tools', payload });
export const bindings = { AWS_SSO_START_URL: 'WORK_START', AWS_PROFILE: 'WORK_PROFILE' };
const provenance = {
  source: 'registry' as const,
  publisher: `fy_daemon_${'A'.repeat(43)}`,
  publisherName: 'Publisher',
  registryId: `cat_${'B'.repeat(22)}`,
  registryName: 'Tools',
  itemId: `itm_${'C'.repeat(22)}`,
  kind: 'tool' as const,
  name: 'cloud-tools',
  version: 1,
  digest: `sha256:${'0'.repeat(64)}`,
};
export const approval = { bindings, provenance, governance: undefined };

export function bundleWorld() {
  const base = world();
  const log: string[] = [];
  let failAdd = '';
  let failRemove = '';
  let failBuild = false;
  const change: ChangeProject = async (project, work) =>
    await base.service.change(project, async tx => {
      log.push('change');
      return await work({
        ...tx,
        add: async (request, options) => {
          const name = request.package?.manifest.name ?? '';
          log.push(`add:${name}`);
          if (name === failAdd) throw new Error('tool add failed');
          return await tx.add(request, options);
        },
        remove: async (tool, name) => {
          log.push(`remove:${tool}`);
          if (tool === failRemove) throw new Error('tool remove failed');
          return await tx.remove(tool, name);
        },
      });
    });
  const provider = toolBundleProvider({
    change,
    projects: async () => PROJECTS,
    packages: base.packages,
    installs: base.installs,
    build: async () => {
      log.push('build');
      if (failBuild) throw new Error('build failed');
    },
  });
  return {
    ...base,
    provider,
    log,
    contents: async () => await bundleContents(base.packages, base.installs, ID_A, ['aws', 'cloud', 'extra']),
    fail: (input: { add?: string; remove?: string; build?: boolean }) => {
      failAdd = input.add ?? '';
      failRemove = input.remove ?? '';
      failBuild = input.build ?? false;
    },
  };
}
