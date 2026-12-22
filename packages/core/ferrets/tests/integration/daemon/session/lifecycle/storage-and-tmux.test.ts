import { afterEach, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { diskSessionsRoot } from '@ferretry/kernel/testing';
import should from 'should';
import { FileSessionEnvironmentStore } from '../../../../../daemon/adapters/session/lifecycle/file-session-environment-store.ts';
import { FileSessionTaskStore } from '../../../../../daemon/adapters/session/lifecycle/file-session-task-store.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import { recordingSyncs } from '../../../../support/daemon/recording-syncs.ts';
const homes = new Set<string>();
afterEach(async () => {
  for (const home of homes) await rm(home, { recursive: true, force: true });
  homes.clear();
});
async function temporaryHome(prefix: string) {
  const home = await mkdtemp(join(tmpdir(), prefix));
  homes.add(home);
  return home;
}
async function storeRoot(prefix: string, id: string, observe?: Parameters<typeof diskSessionsRoot>[2]) {
  const home = await temporaryHome(prefix);
  const { root, folder } = await diskSessionsRoot(home, id, observe);
  // `folder` is the `sessions` folder that holds this session's own (`join(folder, id)`).
  return { root, folder: dirname(folder) };
}

describe('FileSessionTaskStore', () => {
  it('should write turn one privately inside the session directory and return the file to open', async () => {
    // Arrange
    const { root, folder } = await storeRoot('ferretry-task-store-', 'task-session');
    const id = parseSessionId('task-session');
    const subject = new FileSessionTaskStore(root, id);

    // Act
    const actual = await subject.writeAssignedTask(id, '# Assigned task\n\nDo the work\n');

    // Assert
    should(actual).equal(join(folder, 'task-session', 'turns', 'turn-001.md'));
    should(await readFile(actual, 'utf8')).equal('# Assigned task\n\nDo the work\n');
    should((await stat(actual)).mode & 0o777).equal(0o600);
    should((await stat(join(folder, 'task-session', 'turns'))).mode & 0o777).equal(0o700);
  });

  it('should persist the document, its directory and the entries naming it before returning', async () => {
    // Arrange: the lifecycle writes this and then begins the durable turn-one effect, so a document
    // that only reached the page cache lets a power cut strand a session that can never be assigned.
    const synced: string[] = [];
    const { root, folder } = await storeRoot('ferretry-task-store-', 'durable-session', recordingSyncs(synced));
    const id = parseSessionId('durable-session');
    const subject = new FileSessionTaskStore(root, id);

    // Act
    const file = await subject.writeAssignedTask(id, 'work\n');

    // Assert: parents first and oldest ancestor first — this write created both the session folder
    // and `turns`, so the chain reaches the `sessions` folder that names the session — then the turns
    // directory once the rename has published the file into it.
    const turns = join(folder, 'durable-session', 'turns');
    should(synced).eql([folder, join(folder, 'durable-session'), turns]);
    should(await readFile(file, 'utf8')).equal('work\n');
    should(await readdir(turns)).eql(['turn-001.md']);
  });

  it('should sync an identical replay in place rather than replacing the inode', async () => {
    // Arrange: a retried launch and a fork replay both arrive with byte-identical content, and the
    // agent may be mid-read of the very file it was told to open.
    const synced: string[] = [];
    const { root, folder } = await storeRoot('ferretry-task-store-', 'replayed-session', recordingSyncs(synced));
    const id = parseSessionId('replayed-session');
    const subject = new FileSessionTaskStore(root, id);
    const file = await subject.writeAssignedTask(id, 'same\n');
    const before = await stat(file);
    synced.length = 0;

    // Act
    const again = await subject.writeAssignedTask(id, 'same\n');

    // Assert: the same inode, still durable, and no temporary left behind. The SESSION directory is
    // synced even though this call created nothing — the attempt that created `turns` may not have
    // reached its own sync, so each call persists the entry naming it on its own behalf.
    should(again).equal(file);
    should((await stat(file)).ino).equal(before.ino);
    const replayedTurns = join(folder, 'replayed-session', 'turns');
    should(synced).eql([join(folder, 'replayed-session'), replayedTurns]);
    should(await readdir(join(folder, 'replayed-session', 'turns'))).eql(['turn-001.md']);
  });

  it('should replace differing content atomically and leave no temporary behind', async () => {
    // Arrange
    const { root, folder } = await storeRoot('ferretry-task-store-', 'changed-session');
    const id = parseSessionId('changed-session');
    const subject = new FileSessionTaskStore(root, id);
    const file = await subject.writeAssignedTask(id, 'first\n');
    const before = await stat(file);

    // Act
    await subject.writeAssignedTask(id, 'second\n');

    // Assert: a genuinely different assignment does replace the inode, which is what makes the
    // publication atomic — a reader sees one document or the other, never a mixture.
    should(await readFile(file, 'utf8')).equal('second\n');
    should((await stat(file)).ino).not.equal(before.ino);
    should(await readdir(join(folder, 'changed-session', 'turns'))).eql(['turn-001.md']);
  });

  it('should refuse when the path stops naming the document it proved, without overwriting it', async () => {
    // Arrange: the exact-replay path proves a file, then syncs the directory — and THAT await is
    // when a concurrent writer can publish over the name by rename. The substitution happens right
    // after the replay's own sync of `turns`, so the interleaving is the test's rather than a hope
    // about timing.
    let armed = false;
    let substituted = false;
    let turns = '';
    const published = () => join(turns, 'turn-001.md');
    const { root, folder } = await storeRoot(
      'ferretry-task-store-',
      'substituted-session',
      recordingSyncs([], async path => {
        if (!armed || path !== turns || substituted) return;
        substituted = true;
        // Another writer publishing its own document at the same name, by rename, so the path now
        // reaches a different inode while this call still holds the identity it proved.
        const theirs = join(turns, 'theirs.tmp');
        await writeFile(theirs, 'somebody else won the race\n', { encoding: 'utf8', mode: 0o600 });
        await rename(theirs, published());
      }),
    );
    const id = parseSessionId('substituted-session');
    turns = join(folder, 'substituted-session', 'turns');
    const subject = new FileSessionTaskStore(root, id);
    await subject.writeAssignedTask(id, 'same\n');
    armed = true;

    // Act: a byte-identical replay, which is the path that claims "the same file, still durable".
    let refused: Error | undefined;
    try {
      await subject.writeAssignedTask(id, 'same\n');
    } catch (error) {
      refused = error as Error;
    }

    // Assert: it refused rather than reporting a replay it could no longer vouch for, and it did NOT
    // fall through to the overwrite path — the document that won the race is untouched.
    should(substituted).equal(true);
    should(refused?.message).match(/stopped naming the turn-one document this write proved/u);
    should(await readFile(published(), 'utf8')).equal('somebody else won the race\n');
  });

  it('should stop owning the temporary name once the document is published', async () => {
    // Arrange: the interleaving itself. After the rename the name is free again, and the directory
    // sync that follows is an await — so the foreign temporary is created DURING that await, which is
    // exactly when a real second writer would take the reused name. Deterministic: the observed sync
    // is the scheduling point rather than a hope about timing.
    let plantedDuringSync = false;
    let published = '';
    let reused = '';
    const { root, folder } = await storeRoot(
      'ferretry-task-store-',
      'published-session',
      recordingSyncs([], async () => {
        if (plantedDuringSync) return;
        if ((await stat(published).catch(() => undefined)) === undefined) return;
        plantedDuringSync = true;
        await writeFile(reused, 'another writer\n', { encoding: 'utf8', mode: 0o600 });
      }),
    );
    const id = parseSessionId('published-session');
    published = join(folder, 'published-session', 'turns', 'turn-001.md');
    reused = join(folder, 'published-session', 'turns', '.turn-001.md.t1.tmp');
    const subject = new FileSessionTaskStore(root, id);

    // Act
    const file = await subject.writeAssignedTask(id, 'first\n');

    // Assert: the document is published and the stranger's temporary — created while this call was
    // still inside its own sync — survived the cleanup on the way out.
    should(plantedDuringSync).equal(true);
    should(await readFile(file, 'utf8')).equal('first\n');
    should(await readFile(reused, 'utf8')).equal('another writer\n');
  });

  it('should stop owning the environment temporary once the credential file is published', async () => {
    // Arrange: the same window, in the one file that holds a session's plaintext credential.
    const id = parseSessionId('published-environment');
    let plantedDuringSync = false;
    let published = '';
    let reused = '';
    const { root, folder } = await storeRoot(
      'ferretry-environment-store-',
      'published-environment',
      recordingSyncs([], async () => {
        if (plantedDuringSync) return;
        if ((await stat(published).catch(() => undefined)) === undefined) return;
        plantedDuringSync = true;
        await writeFile(reused, 'another writer\n', { encoding: 'utf8', mode: 0o600 });
      }),
    );
    const directory = join(folder, id);
    published = join(directory, 'environment.json');
    reused = join(directory, '.environment.json.t1.tmp');
    const subject = new FileSessionEnvironmentStore(root, id);

    // Act
    await subject.write(id, { FY_SESSION_BOARD_CAPABILITY: 'mine' });

    // Assert: the credential is published and the stranger's temporary survives. Cleanup reaching
    // past the rename here would destroy the only copy of somebody else's session credential.
    should(plantedDuringSync).equal(true);
    should(await subject.read(id)).eql({ FY_SESSION_BOARD_CAPABILITY: 'mine' });
    should(await readFile(reused, 'utf8')).equal('another writer\n');
  });

  it('should never delete a colliding temporary it did not create', async () => {
    // Arrange: a temporary already at the name this call would use — another writer's in-flight
    // document. The root's first temporary name is determinate, which makes the collision certain.
    const { root, folder } = await storeRoot('ferretry-task-store-', 'collided-session');
    const id = parseSessionId('collided-session');
    const subject = new FileSessionTaskStore(root, id);
    const turns = join(folder, 'collided-session', 'turns');
    await mkdir(turns, { recursive: true, mode: 0o700 });
    const foreign = join(turns, '.turn-001.md.t1.tmp');
    await writeFile(foreign, 'someone else is mid-write\n', { encoding: 'utf8', mode: 0o600 });

    // Act
    let refused: unknown;
    try {
      await subject.writeAssignedTask(id, 'mine\n');
    } catch (error) {
      refused = error;
    }

    // Assert: the exclusive create lost, so this call owns nothing — and cleaning up on the way out
    // would have destroyed the other writer's document.
    should((refused as NodeJS.ErrnoException | undefined)?.code).equal('EEXIST');
    should(await readFile(foreign, 'utf8')).equal('someone else is mid-write\n');
  });

  it('should be repeatable so a retried launch can re-deliver the same assignment', async () => {
    // Arrange
    const { root } = await storeRoot('ferretry-task-store-', 'retried-session');
    const id = parseSessionId('retried-session');
    const subject = new FileSessionTaskStore(root, id);

    // Act
    const first = await subject.writeAssignedTask(id, 'first\n');
    const second = await subject.writeAssignedTask(id, 'second\n');

    // Assert
    should(second).equal(first);
    should(await readFile(first, 'utf8')).equal('second\n');
  });
});
