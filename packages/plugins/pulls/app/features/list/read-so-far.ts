/** The line when a big project's snapshot kept only the newest PRs of some repositories, so a repository with none is not taken for a quiet one. */
export const CUT_BY_BYTES_WORDS = 'This project is large: some repositories show only their newest pull requests.';

/** What a person is told while a big project's first read is not done, so a list never looks whole when it is not. */
export const readSoFar = (read: number, waiting: number, unreadable = 0): string => {
  const total = read + waiting + unreadable;
  const still = waiting === 0 ? '' : ` ${waiting} not read yet, the rest follows.`;
  const failed = unreadable === 0 ? '' : ` ${unreadable} could not be read.`;
  return `Read ${read} of ${total} repositories.${still}${failed}`;
};
