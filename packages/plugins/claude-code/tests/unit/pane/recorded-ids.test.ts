import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHarnessDialog, recordedDialogId } from '../../../daemon/lib/pane/harness-dialog.ts';
import { parsePermissionPrompt, recordedPermissionId } from '../../../daemon/lib/pane/permission-prompt.ts';

/**
 * ONE PROMPT, TWO IDS. The runner reads a pane without this plugin and spells the harness as Ferrets' state document does
 * (`claude`), and a prompt's id digests that spelling; this plugin spells it `claude-code`. The card holds the id Ferrets
 * recorded, so the answer must know it. These are the ids the terminals plugin's own parse gives each captured frame
 * (the same table is pinned there), so a change on either side breaks a test on the other.
 */

const RECORDED_PERMISSION_IDS: Readonly<Record<string, string>> = {
  'claude-2.1.220-bash': 'b1a6b31be3d3d65d',
  'claude-2.1.220-edit': '192081887640b472',
  'claude-2.1.220-mcp': 'fdfec45116f112f7',
  'claude-2.1.220-plan': 'a68f676ae432c4c4',
  'claude-2.1.220-read-outside': '8369ab4762ba8af5',
  'claude-2.1.220-webfetch': 'dc6e3af3590e4ae9',
  'claude-2.1.220-write-outside': '0b2506d5198588bb',
  'claude-2.1.220-write': '3583938eb56e2abc',
  'claude-2.1.281-bash': '32a346c69eabb7dc',
  'claude-2.1.281-edit': '67c685639623244d',
  'claude-2.1.281-mcp': '13fe652f20a7c8fd',
  'claude-2.1.281-plan': 'a0e5c3aae23f54b8',
  'claude-2.1.281-read-outside': '15e254453e01352b',
  'claude-2.1.281-webfetch': 'ddcffecdbaee0fe7',
  'claude-2.1.281-write-outside': '54bbc7b8c8e89dba',
  'claude-2.1.281-write': '019f23216845e9af',
  'claude-2.1.353-bash-short-45': '36cb92f480bfba86',
  'claude-2.1.353-bash-short-100': '5e34086c2f5113be',
  'claude-2.1.353-bash-multi-45': '563ec2e2b6750c40',
  'claude-2.1.353-bash-multi-100': '799f565848ff9aba',
  'claude-2.1.353-bash-manual-desc-100': 'c552d4f28a877a1c',
  'claude-2.1.353-bash-manual-short-45': '9989bc9df9a67b6f',
  'claude-2.1.353-bash-manual-long-100': 'eb73e5b1956ad327',
  'claude-2.1.353-bash-manual-multi-100': 'ab225dd40122cb0e',
  'claude-2.1.353-bash-manual-multi-45': '44ec4c6049d49aa2',
  'claude-2.1.353-bash-manual-long-45': 'ae4005279ef37201',
  'claude-2.1.353-bash-manual-blank-45': 'cd26d1d0a85fa1b2',
};

const RECORDED_DIALOG_IDS: Readonly<Record<string, string>> = {
  'claude-2.1.220-mcp-servers': '1059ab450a27f463',
  'claude-2.1.220-settings-error': 'd22104f390283939',
  'claude-2.1.281-mcp-servers': '1059ab450a27f463',
  'claude-2.1.281-settings-error': 'd22104f390283939',
  'claude-2.1.281-spend-limit': '0db532a36ff416f9',
};

const frame = (dir: string, name: string): string =>
  readFileSync(join(import.meta.dir, '../../fixtures', dir, `${name}.txt`), 'utf8');

describe('the id the runner records for a prompt is rebuilt from what this plugin reads', () => {
  test.each(Object.entries(RECORDED_PERMISSION_IDS))('permission %s', (name, recorded) => {
    const read = parsePermissionPrompt(frame('permission-prompts', name));
    expect(read).toBeDefined();
    expect(recordedPermissionId(read!)).toBe(recorded);
    // The two spellings are two ids: that is the reason the answer accepts both.
    expect(read!.id).not.toBe(recorded);
  });

  test.each(Object.entries(RECORDED_DIALOG_IDS))('dialog %s', (name, recorded) => {
    const read = parseHarnessDialog(frame('harness-dialogs', name));
    expect(read).toBeDefined();
    expect(recordedDialogId(read!)).toBe(recorded);
    expect(read!.id).not.toBe(recorded);
  });
});
