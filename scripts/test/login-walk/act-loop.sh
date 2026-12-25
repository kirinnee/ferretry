  printf '%s TYPED len=%s first=%.200s\n' "$(date +%T)" "${#line}" "${line}" >>"__H__/acts.log"
  act "${line}"
  # The round prompt is not typed: a turn file holds it and the typed line says "Read the file <path> now". The made-up model reads it.
  case "${line}" in
  "Read the file "*" now, then"*)
    turnfile="$(printf '%s' "${line}" | sed -n 's/^Read the file \(.*\) now, then.*$/\1/p')"
    if [ -n "${turnfile}" ] && [ -r "${turnfile}" ]; then
      printf '%s READ %s\n' "$(date +%T)" "${turnfile}" >>"__H__/acts.log"
      act "$(cat "${turnfile}")"
    fi
    ;;
  esac
