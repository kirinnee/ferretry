import { type DestinationDecl, destinationCommands } from '@ferretry/app';

/**
 * Registries' places in the command bar (`shell.commands`), in v4's words: Sharing, and the two doors into it that name a
 * tab (what you subscribe to, and publishing skills). The tabs sit right after Sharing itself.
 */
export const registriesCommands = destinationCommands('registry', [
  {
    screen: 'find',
    label: 'Find',
    description: 'Search every registry and public list for skills, MCP servers, tools and plugins',
    keywords: ['search', 'find', 'registry', 'download', 'skills', 'mcp', 'tools', 'plugins', 'browse'],
    order: 39,
  },
  {
    screen: 'sharing',
    label: 'Sharing',
    description: 'Share skills and MCP servers, see what is shared with you, and who can read your registries',
    keywords: ['share', 'registry', 'registries', 'people', 'members', 'skills', 'mcp'],
    order: 40,
  },
  {
    id: 'screen-registry.sharing-shared',
    screen: 'sharing',
    params: { tab: 'shared' },
    label: 'Subscriptions',
    description: 'Registries you subscribe to, and what you can install from them',
    keywords: [
      'shared',
      'shared with me',
      'received',
      'invite',
      'join',
      'subscribe',
      'install',
      'publisher',
      'registries',
    ],
    order: 41,
  },
  {
    id: 'screen-registry.sharing-publish',
    screen: 'sharing',
    params: { tab: 'registries' },
    label: 'Publish skills…',
    description: 'Put skills from this machine in a registry others can subscribe to',
    keywords: ['share', 'share a skill', 'skill', 'publish', 'send', 'give', 'registry'],
    order: 42,
  },
] satisfies readonly DestinationDecl[]);
