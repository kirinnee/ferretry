/** What a person is told while a big project's first read is not done, so a list never looks whole when it is not. */
export const readSoFar = (read: number, waiting: number): string =>
  `Read ${read} of ${read + waiting} repositories. ${waiting} not read yet, the rest follows.`;
