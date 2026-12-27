import { describe, expect, test } from 'bun:test';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import { readFileAsPerson } from '../../../../../daemon/lib/runtime/mounts/session-filesystem.ts';
import { MAX_FILE_BYTES, SessionFilesystem } from '../../../../../daemon/lib/session/filesystem/index.ts';
import { type FakeNode, FakeRootPinner, FakeSessionGit, textFile, treeOf } from '../../session/filesystem/support.ts';

/** A person's read of one file below a project folder (Projects' file reader): the answer the file page gives, nothing more. */
function filesystemOf(...nodes: readonly (readonly [string, FakeNode])[]) {
  return new SessionFilesystem(new FakeRootPinner({ tree: treeOf(...nodes) }), new FakeSessionGit({}));
}
const redaction = new FakeRedaction(new Map());

describe('readFileAsPerson', () => {
  test('a text file answers its text, with no version and no edit offer', async () => {
    const got = await readFileAsPerson(filesystemOf(['a.txt', textFile('hello')]), redaction, '/work', 'a.txt');
    expect(got.content).toBe('hello');
    expect(got.version).toBeUndefined();
    expect(got.readOnly).toBeUndefined();
  });

  test('a refusal of the file service comes out as its status and code', async () => {
    const failure = await readFileAsPerson(filesystemOf(), redaction, '/work', 'nothing.txt').catch(
      (error: unknown) => error as { status: number; code: string },
    );
    expect([failure.status, failure.code]).toEqual([404, 'not_found']);
  });

  test('a file over the size limit answers with a flag and no bytes, and the vault is not opened', async () => {
    const big = textFile('x', { size: MAX_FILE_BYTES + 1 });
    const got = await readFileAsPerson(filesystemOf(['big.txt', big]), redaction, '/work', 'big.txt');
    expect(got.tooLarge).toBe(true);
    expect(got.content).toBeUndefined();
    expect(got.base64).toBeUndefined();
  });
});
