/** The same stable-inode OS lock is shared by key rotation and standalone installation attempts. */
export { lockPrivateFile as lockRotation } from '@ferretry/kernel/worker';
