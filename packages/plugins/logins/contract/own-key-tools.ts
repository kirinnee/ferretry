/**
 * The one variable each tool with a KEY OF ITS OWN is given (GitHub Copilot's token, Kiro's API key), by the tool's key. A launch gives such
 * a tool this and no other provider's key, and never gives this one to another tool.
 */
export const OWN_KEY_VARIABLES = { copilot: 'COPILOT_GITHUB_TOKEN', kiro: 'KIRO_API_KEY' } as const;
