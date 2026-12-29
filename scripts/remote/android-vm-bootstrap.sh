#!/usr/bin/env bash
set -euo pipefail

# Bootstraps the Android emulator VM (docs/android-vm.md). RUN BY THE OWNER, on the VM, after SSH-ing in;
# never by Ferretry and never against AWS: this script calls no AWS API, no instance metadata and no `aws` CLI.
# It runs as the normal login user (Ubuntu 24.04) and uses `sudo` only for apt and the `kvm` group.
#
#   android-vm-bootstrap.sh
#
# Idempotent: every step looks first and skips what is already done, so a second run (or one after the
# log-out the kvm group needs) changes nothing and downloads nothing.
#
# Steps: 1 KVM check (fails first, with a sentence) · 2 apt packages · 3 kvm group · 4 SDK command-line
# tools (pinned build + sha256) · 5 SDK packages · 6 AVDs · 7 environment file and the emulator's own check · 8 worker (not installed here: see the note at the end).
#
# Settings (all optional):
#   ANDROID_VM_API          Android API level of the system image          (default 35)
#   ANDROID_VM_AVDS         "name:device" pairs, space separated           (default "fy-phone:pixel_8 fy-tablet:pixel_tablet")
#   ANDROID_VM_SDK_ROOT     where the SDK lives                            (default ~/android-sdk)
#   ANDROID_VM_TOOLS_BUILD  / ANDROID_VM_TOOLS_SHA256   the cmdline-tools build and its checksum
#
# ANDROID_VM_CPUINFO, ANDROID_VM_KVM_DEV and ANDROID_VM_ENV_DIR exist for the TESTS ONLY
# (scripts/remote/android-vm-bootstrap.test.ts): they point the checks at fixtures; the tests also put stub
# `sudo`, `curl`, `unzip` and SDK tools first on PATH, so no real download or install ever runs there.

[ "$(uname -s)" != "Linux" ] && echo "❌ This script sets up a Linux VM; it does not run on $(uname -s)." >&2 && exit 1
[ "$(id -u)" = "0" ] && echo "❌ Run this as the normal login user, not root: the emulator should not run as root. It asks sudo only where needed." >&2 && exit 1

api="${ANDROID_VM_API:-35}"
avds="${ANDROID_VM_AVDS:-fy-phone:pixel_8 fy-tablet:pixel_tablet}"
sdk="${ANDROID_VM_SDK_ROOT:-${HOME}/android-sdk}"
tools_build="${ANDROID_VM_TOOLS_BUILD:-11076708}"
tools_sha256="${ANDROID_VM_TOOLS_SHA256:-2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258}"
cpuinfo="${ANDROID_VM_CPUINFO:-/proc/cpuinfo}"
kvm_dev="${ANDROID_VM_KVM_DEV:-/dev/kvm}"
env_dir="${ANDROID_VM_ENV_DIR:-${HOME}/.config/ferretry}"
env_file="${env_dir}/android-vm.env"
image="system-images;android-${api};google_apis;x86_64"

# ─── 1. KVM check: the emulator is unusably slow without it, so fail before changing anything ────────────────
echo "🧪 Checking hardware virtualisation (KVM)..."

grep -Eq '^flags[[:space:]]*:.*[[:space:]](vmx|svm)([[:space:]]|$)' "${cpuinfo}" ||
  { echo "❌ This VM shows no hardware virtualisation (no vmx or svm CPU flag): it was launched without nested virtualisation. Stop it, run 'aws ec2 modify-instance-cpu-options --instance-id <id> --nested-virtualization enabled' (or launch a new one with --cpu-options NestedVirtualization=enabled; step 2 of docs/android-vm.md), then start it and run this script again. Not every instance type supports it: m8i.xlarge does." >&2 && exit 1; }

[ ! -c "${kvm_dev}" ] &&
  echo "❌ The CPU supports virtualisation but ${kvm_dev} does not exist: the kernel module is not loaded. Run 'sudo modprobe kvm_intel' (AMD: 'sudo modprobe kvm_amd'); if it prints an error, the VM has nested virtualisation switched off (step 2 of docs/android-vm.md)." >&2 && exit 1

echo "✅ KVM present: ${kvm_dev}, CPU virtualisation flag found"

# ─── 2. apt packages (only the ones that are missing) ─────────────────────────────────────────────────────────
missing=""
for pkg in openjdk-17-jdk-headless unzip curl libpulse0 libnss3 libgl1; do
  dpkg-query -W -f='${Status}' "${pkg}" 2>/dev/null | grep -q 'ok installed' || missing="${missing}${pkg} "
done
if [ -n "${missing}" ]; then
  echo "📦 Installing apt packages: ${missing}"
  sudo apt-get update
  # shellcheck disable=SC2086 # one word per package
  sudo apt-get install -y --no-install-recommends ${missing}
else
  echo "✅ apt packages already installed"
fi

# ─── 3. kvm group: the emulator opens /dev/kvm as you ─────────────────────────────────────────────────────────
user="$(id -un)"
if ! id -nG "${user}" | tr ' ' '\n' | grep -qx kvm; then
  echo "⚙️ Adding ${user} to the kvm group"
  sudo usermod -aG kvm "${user}"
  joined=1
fi
if [ ! -r "${kvm_dev}" ] || [ ! -w "${kvm_dev}" ]; then
  echo "❌ ${user} cannot read and write ${kvm_dev} yet. ${joined:+You were just added to the kvm group. }Log out and SSH back in (a group change only reaches new logins), then run this script again; it skips the finished steps." >&2
  exit 1
fi

# ─── 4. SDK command-line tools: a pinned build, checked against its sha256 ────────────────────────────────────
tools="${sdk}/cmdline-tools/latest"
if [ ! -x "${tools}/bin/sdkmanager" ]; then
  echo "📦 Downloading Android command-line tools build ${tools_build}..."
  tmp="$(mktemp -d)"
  trap 'rm -rf "${tmp}"' EXIT
  curl -fsSL --connect-timeout 30 --max-time 900 "https://dl.google.com/android/repository/commandlinetools-linux-${tools_build}_latest.zip" -o "${tmp}/tools.zip"
  echo "${tools_sha256}  ${tmp}/tools.zip" | sha256sum -c --status ||
    { echo "❌ The downloaded command-line tools do not match the pinned sha256 (${tools_sha256}); nothing was installed. If you changed ANDROID_VM_TOOLS_BUILD, change ANDROID_VM_TOOLS_SHA256 with it." >&2 && exit 1; }
  mkdir -p "${sdk}/cmdline-tools"
  unzip -q "${tmp}/tools.zip" -d "${tmp}/unzipped"
  rm -rf "${tools}"
  mv "${tmp}/unzipped/cmdline-tools" "${tools}"
  echo "✅ Command-line tools installed: ${tools}"
else
  echo "✅ Command-line tools already installed: ${tools}"
fi
export ANDROID_HOME="${sdk}" ANDROID_SDK_ROOT="${sdk}"
export PATH="${tools}/bin:${sdk}/platform-tools:${sdk}/emulator:${PATH}"

# ─── 5. SDK packages: platform-tools (adb), the emulator, one system image ────────────────────────────────────
installed="$(sdkmanager --list_installed 2>/dev/null || true)"
want=""
for pkg in "platform-tools" "emulator" "platforms;android-${api}" "${image}"; do
  grep -qF "${pkg}" <<<"${installed}" || want="${want}${pkg}"$'\n'
done
if [ -n "${want}" ]; then
  echo "📦 Accepting SDK licences and installing: $(tr '\n' ' ' <<<"${want}")"
  sdkmanager --licenses >/dev/null < <(yes)
  mapfile -t packages <<<"${want%$'\n'}"
  sdkmanager --install "${packages[@]}"
else
  echo "✅ SDK packages already installed"
fi

# ─── 6. AVDs: the virtual phones; created once, never overwritten ─────────────────────────────────────────────
# Create only when the list SUCCEEDED and shows no AVD of that name: a failed list says nothing about what exists,
# and creating on a guess could replace a phone that holds the owner's data. So a failed list stops here.
if ! existing="$(avdmanager list avd -c 2>&1)"; then
  echo "❌ Could not list the existing AVDs (avdmanager list avd failed: ${existing}). Nothing was created, so no existing AVD can be overwritten. Fix the error above and run this script again." >&2
  exit 1
fi
for pair in ${avds}; do
  name="${pair%%:*}"
  device="${pair#*:}"
  if grep -qx "${name}" <<<"${existing}"; then
    echo "✅ AVD ${name} already exists"
  else
    echo "📦 Creating AVD ${name} (${device}, Android API ${api})"
    avdmanager create avd --name "${name}" --device "${device}" --package "${image}" </dev/null
  fi
done

# ─── 7. environment file: so every later login (and the worker) finds adb and the emulator ────────────────────
mkdir -p "${env_dir}"
cat >"${env_file}" <<EOF
# Written by scripts/remote/android-vm-bootstrap.sh; safe to regenerate.
export ANDROID_HOME="${sdk}"
export ANDROID_SDK_ROOT="${sdk}"
export PATH="${tools}/bin:${sdk}/platform-tools:${sdk}/emulator:\${PATH}"
EOF
echo "📝 Wrote ${env_file}"
grep -qsF "${env_file}" "${HOME}/.profile" || echo ". \"${env_file}\"" >>"${HOME}/.profile"

# The emulator's own verdict, last: it says "KVM is installed and usable" or why not.
emulator -accel-check

# ─── 8. worker install: NOT DONE BY THIS SCRIPT ───────────────────────────────────────────────────────────────
# The worker program (`fyw`) exists, but it comes from Ferretry's release, not from here: this script pins no release address and
# holds no pairing code (a code is a live credential: mint it in the app, Settings, Machines, and type it yourself). After this
# script: install `fyw` from the release for this machine, run `fyw register '<link>'`, then `fyw install --offer android`
# (docs/android-vm.md, step 4). This script never calls AWS.
echo "⚠️ Worker install skipped: this script does not install the worker. Install fyw from Ferretry's release, register it with a link from the app, then run fyw install --offer android (docs/android-vm.md, step 4)."

echo "✅ Android VM ready. AVDs: ${avds}"
