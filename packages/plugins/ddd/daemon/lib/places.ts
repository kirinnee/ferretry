/** The file a project says its contexts in: one for all of them. */
export const CONTEXTS_FILE = 'CONTEXTS.yaml';

/**
 * Where it is looked for, from the work folder down, the first one found counts: the same places as a project's word list (`UL.yaml`).
 * A fixed list on purpose: a repository is never searched.
 */
export const CONTEXTS_PLACES: readonly string[] = ['', 'docs', 'docs/standards', 'docs/domain'].map(folder =>
  folder === '' ? CONTEXTS_FILE : `${folder}/${CONTEXTS_FILE}`,
);
