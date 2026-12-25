  printf '%s %s TYPED len=%s first=%.100s\n' "$(date +%T)" "${FY_SESSION_ID:-?}" "${#line}" "${line}" >>"__H__/acts.log"
  act "${line}"
  case "${line}" in
  "Read the file "*" now, then"*)
    turnfile="$(printf '%s' "${line}" | sed -n 's/^Read the file \(.*\) now, then.*$/\1/p')"
    if [ -n "${turnfile}" ] && [ -r "${turnfile}" ]; then
      printf '%s %s READ %s\n' "$(date +%T)" "${FY_SESSION_ID:-?}" "${turnfile}" >>"__H__/acts.log"
      act "$(cat "${turnfile}")"
    fi
    ;;
  esac
