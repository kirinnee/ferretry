/**
 * THE ONE LIST OF GIT HOSTS FERRETRY KNOWS.
 *
 * Git accounts (a connection to a host) and Projects (a repository recognised on a host) both name a provider, and they
 * must agree on the list. Neither contract may import the other (the contract graph allows no such edge), so the list
 * has exactly one owner, here, and both import it (fact-ownership). Adding a host is one more member.
 */
export const GIT_PROVIDERS = ['github'] as const;

export type GitProvider = (typeof GIT_PROVIDERS)[number];
