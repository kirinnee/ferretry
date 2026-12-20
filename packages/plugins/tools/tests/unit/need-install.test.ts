import { describe, expect, test } from 'bun:test';
import { installLines } from '../../contract/index.ts';
import { installApproval } from '../../daemon/lib/need-install.ts';
import { manifest, skill } from './support.ts';

describe('the package and skill a first install approves', () => {
  test('property and file ordering do not change its digest; any metadata or skill byte does', () => {
    const pkg = manifest();
    const files = skill();
    const approval = installApproval(pkg, files);
    expect(
      installApproval(Object.fromEntries(Object.entries(pkg).reverse()) as typeof pkg, files.toReversed()),
    ).toEqual(approval);
    expect(installApproval({ ...pkg, title: undefined }, files)).not.toEqual(approval);
    expect(installApproval({ ...pkg, bin: 'another' }, files)).not.toEqual(approval);
    expect(installApproval(pkg, [{ path: 'SKILL.md', content: 'another' }])).not.toEqual(approval);
  });
  test('the full address and lock, skill, command, slots and mapped names are shown without secret values', () => {
    const pkg = manifest();
    const text = installLines(pkg).join('\n');
    for (const words of [pkg.flake.ref, pkg.flake.lock, pkg.skill, 'AWS_SSO_START_URL', 'AWS_AWS_AWS_PROFILE'])
      expect(text).toContain(words);
    expect(installLines(manifest({ secrets: [], bin: 'program' })).join(' ')).toContain('- command ` program `');
    expect(installLines(manifest({ secrets: [] })).join(' ')).toContain('needs no secrets');
    expect(installLines(manifest({ flake: { ...pkg.flake, ref: 'path:has`ticks' } })).join(' ')).toContain(
      '`` path:has`ticks ``',
    );
    expect(installLines(manifest({ name: 'x'.repeat(48) })).join(' ')).toContain('name too long');
  });
});
