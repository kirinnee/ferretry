  printf '%s TYPED len=%s first=%.200s\n' "$(date +%T)" "${#line}" "${line}" >>"__H__/acts.log"
  act "${line}"
