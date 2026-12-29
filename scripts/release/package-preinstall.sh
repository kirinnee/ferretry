#!/bin/sh
# Runs as root before a Ferretry 5 deb or rpm is unpacked (nfpms `scripts.preinstall`). It looks at what the package REPLACES, not at
# a user's folder (a package knows no user's home): Ferretry 4 is replaced only on purpose, because 5 does not read 4's home
# and a running version 4 service would be left without its programs. Refusing here leaves version 4 whole and the package manager
# unbroken: a failing preinstall stops the install before anything is unpacked.
#   deb: $1 is `install`, `upgrade` or `abort-upgrade`, then a version. ONLY `upgrade 4.x` is a replacement of Ferretry 4 and refused.
#        `install 4.x` means version 4 was REMOVED (leftovers only dpkg knows) and our own words tell the person to install 5 then: it passes.
#        `abort-upgrade <old>` is dpkg undoing a failed upgrade by calling the preinst of the package ALREADY installed (Debian policy, 6.5):
#        a refusal there would leave the package broken, so it always passes.
#   rpm: $1 is a count (1 = first install, 2 = upgrade); the old package is still installed while its pre-install script runs, so rpm can say its version.
set -eu

old=""
case "${1:-}" in
upgrade) old="${2:-}" ;;
[0-9]*)
  if [ "${1}" -ge 2 ] && command -v rpm >/dev/null 2>&1; then
    # No percent sign in this script on purpose: rpm expands its macros inside a scriptlet it carries (a version macro would name the
    # package being installed). `rpm -q fy` prints name-version-release.arch; the version is cut out of that.
    old="$(rpm -q fy 2>/dev/null | sed -n 's/^fy-\([0-9][0-9.]*\)-.*/\1/p' | head -n 1 || true)"
  fi
  ;;
esac

case "${old}" in
4.* | 4)
  cat >&2 <<MSG
Ferretry ${old} is installed, and Ferretry 5 does not replace it as an update: 5 does not read 4's home.
Nothing was changed; Ferretry ${old} is still installed and still runs. To stay on 4, leave this package alone.
To move to 5 on purpose, do this in this order: first \`fy daemon uninstall\` (a stop alone lets its service come back at the next login),
then restart the computer (that ends its ferrets), then move your ~/.ferretry folder aside, then remove the 4 package and install this one,
then \`fy daemon install\`. The steps, with the commands: https://github.com/kirinnee/ferretry/blob/main/docs/migration/v4-to-v5-prompt.md
MSG
  exit 1
  ;;
esac
exit 0
