/**
 * WHETHER A PERSON IS OFFERED "Copy settings from another machine", on the setup page and in Settings › Export & copy.
 *
 * Off since 2026-12-23: pressed on the public build, a copy is refused for every setup. This machine takes no Warden, Voice or
 * Lessons settings from a copy, so the review itself fails, and nothing on the page can leave them out. The flow and its
 * tests stay; when a copy runs to its end again, this becomes `true` and both places offer it.
 */
export const COPY_OFFERED: boolean = false;

/** What stands in its place until then. */
export const COPY_LATER = 'Copying a setup from another computer comes later. Sign in on this computer instead.';
