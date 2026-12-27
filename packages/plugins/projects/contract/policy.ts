import { type CapabilityDemand, policyRef } from '@ferretry/kernel/contract';

/** The grant a remote device needs to register or remove a folder as a project. Gate owns the capability vocabulary. */
export const FILESYSTEM = policyRef('capability', 'filesystem');
export const filesystemConfigure: CapabilityDemand = { capability: FILESYSTEM, axis: 'configure' };

/** Audit kinds this plugin adds. */
export const PROJECT_REGISTERED_AUDIT = policyRef('audit', 'project.registered');
export const PROJECT_REMOVED_AUDIT = policyRef('audit', 'project.removed');

/** Listing the folders under the owner's home, for the project picker: a read, so the `use` axis. */
export const filesystemUse: CapabilityDemand = { capability: FILESYSTEM, axis: 'use' };

/**
 * The right to SEE the connected Git accounts (Git accounts' own `list` demand is this same capability and axis). A folder answer names logins
 * and what each may do, so it asks Git accounts only for a caller that holds it.
 */
export const secretsUse: CapabilityDemand = { capability: policyRef('capability', 'secrets'), axis: 'use' };

/** Audit kind for a folder made from the picker. */
export const PROJECT_FOLDER_CREATED_AUDIT = policyRef('audit', 'project.folder-created');

/** Audit kind for a change to which accounts a project uses (ids only, never a token or a key). */
export const PROJECT_ACCOUNTS_AUDIT = policyRef('audit', 'project.accounts-changed');

/** Audit kind for a change to the order a project's repositories merge in (the project id and `owner/name` addresses). */
export const PROJECT_REPO_ORDER_AUDIT = policyRef('audit', 'project.repo-order-changed');

/** Audit kind for a repository cloned into an existing project (the project id and the folder name, never the address's credentials). */
export const PROJECT_REPO_CLONED_AUDIT = policyRef('audit', 'project.repo-cloned');

/** Audit kinds for a repository from elsewhere added to or taken off a project (the project id and the folder). */
export const PROJECT_EXTRA_REPO_ADDED_AUDIT = policyRef('audit', 'project.extra-repo-added');
export const PROJECT_EXTRA_REPO_REMOVED_AUDIT = policyRef('audit', 'project.extra-repo-removed');

/** Audit kind for a project made of the whole home folder (or above it) after a person confirmed it: the project id and the folder. */
export const PROJECT_HOME_REGISTERED_AUDIT = policyRef('audit', 'project.home-registered');

/** Audit kind for a project renamed (B5-19 S11): the id and the new name. The id, the board and the history stay. */
export const PROJECT_RENAMED_AUDIT = policyRef('audit', 'project.renamed');

/** Audit kind for one worktree removed with its project (the project id and the worktree's folder path, never its content). */
export const PROJECT_WORKTREE_REMOVED_AUDIT = policyRef('audit', 'project.worktree-removed');

/** Audit kind for a project's folder moved (the project id only; the old and the new folder are never written). */
export const PROJECT_MOVED_AUDIT = policyRef('audit', 'project.moved');

/** Audit kinds for a project archived, taken out of the archive, or added again over a deleted project's board (the project id only). */
export const PROJECT_ARCHIVED_AUDIT = policyRef('audit', 'project.archived');
export const PROJECT_UNARCHIVED_AUDIT = policyRef('audit', 'project.unarchived');
export const PROJECT_RESTORED_AUDIT = policyRef('audit', 'project.restored');
