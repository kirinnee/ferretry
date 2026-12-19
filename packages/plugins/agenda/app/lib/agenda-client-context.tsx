/**
 * The plugin client the shell hands this half (`build({ client })`), kept where the views' hooks can reach it: every
 * read and write a hook makes goes through it by route key (`lib/agenda-call.ts`).
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { createContext } from 'react';
import type { AgendaCall } from './agenda-call.ts';

export const AgendaClientContext = createContext<AgendaCall | PluginClient | null>(null);
