/**
 * Onboarding's views: `steps` is per machine (every step the plugins declared, each with the panels they contributed to the
 * `onboarding.step` slot, drawn by `./steps-screen.tsx`, re-exported here with the Setup settings tab that opens it), `flow`
 * is the setup flow. There is no daemon-less first-run page: Connect and Confirm are Access's `/pair` (onboarding O4).
 */

export { createStepsOpener } from './steps-opener.tsx';
export { createSetupTab, createStepsScreen } from './steps-screen.tsx';
export { createStepperPanel } from '../features/stepper/stepper-panel.tsx';
export { createSetupFlow } from '../features/setup-flow/setup-flow.tsx';
export { createAppearancePanel, createNamePanel } from '../features/setup-flow/shell-pages-panels.tsx';
export { createAgentsPanel } from '../features/agents/agents-panel.tsx';
export { createSignInPanel } from '../features/sign-in/sign-in-panel.tsx';
export { createHostToolsPanel, createToolsTab } from '../features/host-tools/host-tools-panel.tsx';
export { createToolsLinePanel } from '../features/host-tools/tools-line-panel.tsx';
export { createTunnelProgramPanel } from '../features/host-tools/tunnel-program-panel.tsx';
export { createPermissionsPanel } from '../features/permissions/permissions-panel.tsx';
export { createMcpPanel } from '../features/mcp/mcp-panel.tsx';
