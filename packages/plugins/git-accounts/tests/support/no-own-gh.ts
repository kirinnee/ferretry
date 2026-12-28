/** Ferretry's own `gh` for rows that ask only which program of the COMPUTER is taken: being asked for it means that none was. */
export const noOwnGh = {
  program: async (): Promise<never> => {
    throw new Error('the gh of this computer was not taken');
  },
};
