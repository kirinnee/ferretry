/**
 * What a project's own tools gave a ferret's last command (docs/project-tools.md) is kept in memory, in one folder per ferret of the
 * login's runtime folder: this prefix and the ferret's id. The harness's shell part writes it; Terminals takes it away when the
 * ferret ends. It may hold a project's secrets, so nobody reads it but that ferret's own next command.
 */
export const KEPT_TOOLS_PREFIX = 'ferretry-tools-';
/** The files in it: what is kept, and the empty one a load that was killed at its start can leave. Nothing else in there is ours. */
export const KEPT_TOOLS_FILE = /\.kept(?:\.\d+)?$|^ferretry-load\.\w+$/u;
