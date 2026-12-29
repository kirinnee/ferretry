/** The file a word list lives in. */
export const UL_FILE_NAME = 'UL.yaml';

/**
 * The places of a project's word lists, relative to its folder, nearest first: the root, then its docs. A FIXED list on purpose: the
 * reader never crawls a repository and never walks up from the folder a ferret works in, so every ferret of a project reads the same.
 */
export const UL_PLACES: readonly string[] = [
  UL_FILE_NAME,
  `docs/${UL_FILE_NAME}`,
  `docs/standards/${UL_FILE_NAME}`,
  `docs/domain/${UL_FILE_NAME}`,
];
