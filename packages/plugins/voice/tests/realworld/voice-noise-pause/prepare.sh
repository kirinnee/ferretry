#!/usr/bin/env bash
set -euo pipefail

# Prepares the clip folder the noise-pause measure reads (`FY_NOISE_CLIPS=<folder>`): real noises from ESC-50 and real voices from
# LibriSpeech, all 16 kHz mono float32 little-endian raw files. No audio is ever committed.
#
#   prepare-clips.sh <output-folder>
#
# Needs: curl, tar, ffmpeg (FFMPEG=<path>), FY_SPEAKER_TARBALL=<dev-clean-2.tar.gz> to reuse a download.
#
# ESC-50: Piczak, "ESC: Dataset for Environmental Sound Classification", ACM MM 2015, https://github.com/karolpiczak/ESC-50,
# CC BY-NC 3.0 (a one-off measure; the decoded files are not redistributed). LibriSpeech: CC BY 4.0 (see the speaker gate's README).

out="${1:-}"
if [[ -z ${out} ]]; then
  echo "usage: prepare.sh <output-folder>" >&2
  exit 2
fi
ffmpeg_bin="${FFMPEG:-ffmpeg}"
command -v "${ffmpeg_bin}" >/dev/null 2>&1 || {
  echo "ffmpeg not found: put it on PATH or set FFMPEG=<path>" >&2
  exit 2
}
base="https://raw.githubusercontent.com/karolpiczak/ESC-50/master"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
curl --fail --silent --show-error --location --output "${work}/esc50.csv" "${base}/meta/esc50.csv"

# category -> our name; twelve clips each (60 s)
declare -A kinds=(["coughing"]=cough ["keyboard_typing"]=typing ["vacuum_cleaner"]=vacuum ["washing_machine"]=washer ["door_wood_creaks"]=creak ["mouse_click"]=click)
for category in "${!kinds[@]}"; do
  name="${kinds[${category}]}"
  mkdir -p "${out}/noise/${name}"
  # header: filename,fold,target,category,esc10,src_file,take
  { grep ",${category}," "${work}/esc50.csv" || true; } | cut -d, -f1 | sort | head -12 | while IFS= read -r file; do
    curl --fail --silent --show-error --location --output "${work}/${file}" "${base}/audio/${file}"
    "${ffmpeg_bin}" -v error -y -i "${work}/${file}" -f f32le -ac 1 -ar 16000 "${out}/noise/${name}/${file%.wav}.f32"
  done
done

# Voices: every fifth utterance of LibriSpeech dev-clean-2, so about 26 speakers, a few each.
tarball="${FY_SPEAKER_TARBALL:-}"
if [[ -z ${tarball} ]]; then
  tarball="${work}/dev-clean-2.tar.gz"
  curl --fail --location --silent --show-error --output "${tarball}" "https://www.openslr.org/resources/31/dev-clean-2.tar.gz"
fi
tar -xzf "${tarball}" -C "${work}"
mkdir -p "${out}/speech"
count=0
while IFS= read -r flac; do
  name="$(basename "${flac}" .flac)"
  "${ffmpeg_bin}" -v error -y -i "${flac}" -f f32le -ac 1 -ar 16000 "${out}/speech/${name}.f32"
  count=$((count + 1))
done < <(find "${work}" -name '*.flac' | sort | awk 'NR % 40 == 1')
echo "prepared noise clips and ${count} utterances in ${out}"
