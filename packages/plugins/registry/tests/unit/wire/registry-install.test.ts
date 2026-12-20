import { describe, expect, it } from 'bun:test';
import {
  REGISTRY_INSTALL_REFUSALS,
  registryInstallPath,
  RegistryInstallPrefsRequestSchema,
  registryInstallsPath,
  RegistryInstallPreviewIdSchema,
  RegistryInstallRequestSchema,
  RegistryInstallTargetSchema,
} from '../../../contract/wire/registry-install.ts';

describe('registry install wire', () => {
  it('accepts a project target by absolute root and harness, and a runtime target by runtime and profile', () => {
    expect(
      RegistryInstallTargetSchema.safeParse({ scope: 'project', projectRoot: '/home/a/repo', harness: 'claude' })
        .success,
    ).toBe(true);
    expect(
      RegistryInstallTargetSchema.safeParse({ scope: 'runtime', runtime: 'claude-a', profile: 'default' }).success,
    ).toBe(true);
  });

  it('refuses a relative project root, an unknown harness and a mixed target', () => {
    for (const target of [
      { scope: 'project', projectRoot: 'repo', harness: 'claude' },
      { scope: 'project', projectRoot: '/repo', harness: 'gemini' },
      { scope: 'project', projectRoot: '/repo', harness: 'claude', runtime: 'x' },
      { scope: 'runtime', runtime: 'x' },
    ]) {
      expect(RegistryInstallTargetSchema.safeParse(target).success).toBe(false);
    }
  });

  it('binds each placeholder to one of the installer’s own secrets, or to nothing — never to a value', () => {
    const previewId = `cip_${'p'.repeat(22)}`;
    expect(
      RegistryInstallRequestSchema.safeParse({
        previewId,
        secretBindings: { GITHUB_TOKEN: 'GITHUB_TOKEN_READONLY', OTHER: null },
      }).success,
    ).toBe(true);
    // A binding names a secret; it cannot carry one.
    expect(
      RegistryInstallRequestSchema.safeParse({ previewId, secretBindings: { GITHUB_TOKEN: 'ghp_abc def' } }).success,
    ).toBe(false);
    expect(RegistryInstallRequestSchema.safeParse({ previewId }).success).toBe(false);
    expect(RegistryInstallPreviewIdSchema.safeParse('cip_short').success).toBe(false);
  });

  it('asks for a hold, a skipped version or both, and lets either be cleared', () => {
    expect(RegistryInstallPrefsRequestSchema.safeParse({ hold: true }).success).toBe(true);
    expect(RegistryInstallPrefsRequestSchema.safeParse({ hold: false, skippedVersion: null }).success).toBe(true);
    expect(RegistryInstallPrefsRequestSchema.safeParse({ skippedVersion: 3 }).success).toBe(true);
    for (const body of [{}, { skippedVersion: 0 }, { hold: 'yes' }, { other: 1 }]) {
      expect(RegistryInstallPrefsRequestSchema.safeParse(body).success).toBe(false);
    }
  });

  it('names the edited refusal', () => {
    expect(REGISTRY_INSTALL_REFUSALS).toContain('registry_install_edited');
  });

  it('keeps every refusal distinct', () => {
    expect(new Set(REGISTRY_INSTALL_REFUSALS).size).toBe(REGISTRY_INSTALL_REFUSALS.length);
  });
});

describe('registry install paths', () => {
  it('names each scope’s apply route and its preview route', () => {
    expect(registryInstallsPath('project')).toBe('/v1/registry-installs/project');
    expect(registryInstallsPath('runtime', true)).toBe('/v1/registry-installs/runtime/preview');
  });

  it('names the route that stays or skips one install', () => {
    expect(registryInstallPath('runtime', 'cin_x')).toBe('/v1/registry-installs/runtime/cin_x');
  });
});
