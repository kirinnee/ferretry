#!/usr/bin/env bash
set -euo pipefail

# Prepares the clip folder the speaker-lock gate reads (`FY_SPEAKER_CLIPS=<folder>`): LibriSpeech "dev-clean-2" (the OpenSLR 31
# "mini LibriSpeech" dev set, 26 speakers, about 2 hours), every utterance decoded to 16 kHz mono float32 little-endian raw files.
# No audio is ever committed: this script makes the folder on the machine that runs the gate.
#
#   prepare-clips.sh <output-folder>
#
# Needs: curl, tar, ffmpeg (or FFMPEG=<path to it>). FY_SPEAKER_TARBALL=<path> uses an already downloaded dev-clean-2.tar.gz.
#
# LibriSpeech: Panayotov, Chen, Povey, Khudanpur, "LibriSpeech: an ASR corpus based on public domain audio books", ICASSP 2015.
# Licence: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), https://www.openslr.org/12 and https://www.openslr.org/31.
# The decoded files are a derivative (resampled, converted to raw floats); they are not redistributed by this repository.

out="${1:-}"
if [[ -z ${out} ]]; then
  echo "usage: prepare-clips.sh <output-folder>" >&2
  exit 2
fi
ffmpeg_bin="${FFMPEG:-ffmpeg}"
if ! command -v "${ffmpeg_bin}" >/dev/null 2>&1; then
  echo "ffmpeg not found: put it on PATH or set FFMPEG=<path>" >&2
  exit 2
fi

url="https://www.openslr.org/resources/31/dev-clean-2.tar.gz"
mkdir -p "${out}/people"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

# 1. The archive (kept out of the output folder so the folder holds only what the gate reads).
tarball="${FY_SPEAKER_TARBALL:-}"
if [[ -z ${tarball} ]]; then
  tarball="${work}/dev-clean-2.tar.gz"
  curl --fail --location --silent --show-error --output "${tarball}" "${url}"
fi
tar -xzf "${tarball}" -C "${work}"

# 2. Each flac becomes <out>/people/<speaker>/<speaker>-<chapter>-<utterance>.f32 (16 kHz, mono, float32le).
count=0
while IFS= read -r flac; do
  name="$(basename "${flac}" .flac)"
  speaker="${name%%-*}"
  mkdir -p "${out}/people/${speaker}"
  "${ffmpeg_bin}" -v error -y -i "${flac}" -f f32le -ac 1 -ar 16000 "${out}/people/${speaker}/${name}.f32"
  count=$((count + 1))
done < <(find "${work}" -name '*.flac' | sort)

# 3. Where the audio came from, kept beside it.
cat >"${out}/SOURCE.txt" <<TXT
LibriSpeech dev-clean-2 (OpenSLR 31), CC BY 4.0. Panayotov, Chen, Povey, Khudanpur, ICASSP 2015.
Decoded by prepare-clips.sh to 16 kHz mono float32le. ${count} utterances.
TXT
echo "prepared ${count} utterances in ${out}"
