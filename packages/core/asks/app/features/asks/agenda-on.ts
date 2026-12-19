/**
 * HOW THIS VIEW KNOWS THE AGENDA PLUGIN IS ON. Agenda is the one plugin that provides Ferrets' `ferrets.needs-you` app hook
 * (`core/ferrets/contract/app-hooks/needs-you.app-hook.ts`), so a daemon whose app half has that hook from `agenda` has Agenda
 * on, and then Agenda draws the asks and this view draws none: the owner never sees two copies. The names are given as
 * strings, as every taker of an app hook does: the name and the plugin id are the whole agreement.
 */
export const AGENDA_PROVIDES = 'ferrets.needs-you';
export const AGENDA_PLUGIN = 'agenda';
