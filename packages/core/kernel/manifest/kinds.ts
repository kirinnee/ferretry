/** What a plugin can add (§4). Each kind brings its contract and conformance suite. */
export type PluginKind =
  | 'command'
  | 'instruction'
  | 'harness'
  | 'login'
  | 'runtime'
  | 'runner'
  | 'tool'
  | 'carrier'
  | 'item'
  | 'view'
  | 'layout'
  | 'theme'
  | 'onboarding'
  | 'session-mode'
  | 'credential-provider';

/** The kinds a data plugin may carry (§3.1). */
export const DATA_KINDS = [
  'instruction',
  'runtime',
  'login',
  'item',
  'layout',
  'theme',
  'command',
  'onboarding',
] as const;
