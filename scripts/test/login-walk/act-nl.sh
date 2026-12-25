# The made-up model for the NEW loop walk. Every line is logged with the ferret's own id (FY_SESSION_ID) so seats and the lead can be told apart.
say() { printf '%s %s %s\n' "$(date +%T)" "${FY_SESSION_ID:-?}" "$*" >>"__H__/acts.log"; }
# Says "done" the way a real ferret does: its own credential on its own id. Then the program ends by itself.
finish() {
  FYURL="$(cat "__H__/url")" FYID="${FY_SESSION_ID}" bun -e 'const r = await fetch(process.env.FYURL+"/v1/ferrets/"+process.env.FYID+"/signal",{method:"POST",headers:{authorization:"Bearer "+process.env.FY_SESSION_TOKEN,"content-type":"application/json","x-fy-request-id":crypto.randomUUID()},body:JSON.stringify({kind:"done",message:"done"})}); console.log("signal done -> "+r.status+" "+(await r.text()).slice(0,160));' >>"__H__/acts.log" 2>&1
}
G="git -c user.name=Invented -c user.email=invented@example.test"
act() {
  text="$1"
  case "${text}" in
  *"stopped you half way"*)
    say "BUILDER WOKEN pwd=$(pwd) head=$(git rev-parse --short HEAD 2>&1) status=[$(git status --short | tr '\n' ' ')] words=$(printf '%s' "${text}" | cut -c1-120)"
    (
      sleep 4
      printf 'part two\n' >part-2.txt
      ${G} add -A >/dev/null 2>&1
      ${G} commit -qm "part two" >>"__H__/acts.log" 2>&1
      say "BUILDER part-2 committed head=$(git rev-parse --short HEAD 2>&1) status=[$(git status --short | tr '\n' ' ')]"
      finish
    ) >/dev/null 2>&1 &
    return 0
    ;;
  *"You are the builder of round"*)
    say "BUILDER START pwd=$(pwd) head=$(git rev-parse --short HEAD 2>&1)"
    case "${text}" in
    *"stopped you half way"*|*"Go on where you stopped"*)
      say "BUILDER WOKEN (the wake words): goes on, writes part-2, commits, says done"
      (
        sleep 4
        printf 'part two\n' >part-2.txt
        ${G} add -A >/dev/null 2>&1
        ${G} commit -qm "part two" >>"__H__/acts.log" 2>&1
        say "BUILDER part-2 committed head=$(git rev-parse --short HEAD 2>&1) status=[$(git status --short | tr '\n' ' ')]"
        finish
      ) >/dev/null 2>&1 &
      return 0
      ;;
    esac
    # First start: part one is written and committed; half.txt is written and never committed; then it works (until stopped, or until the walk lets it finish).
    printf 'part one\n' >part-1.txt
    ${G} add part-1.txt >/dev/null 2>&1
    ${G} commit -qm "part one" >>"__H__/acts.log" 2>&1
    printf 'half of part two, not saved\n' >half.txt
    say "BUILDER part-1 committed head=$(git rev-parse --short HEAD 2>&1); half.txt left uncommitted; works on"
    (
      n=0
      while [ ! -e "__H__/builder-finish" ]; do sleep 3; n=$((n + 1)); [ $((n % 10)) = 0 ] && say "BUILDER still working ($((n * 3)) s)"; done
      say "BUILDER told by the walk to finish"
      printf 'part two\n' >part-2.txt
      ${G} add -A >/dev/null 2>&1
      ${G} commit -qm "part two" >>"__H__/acts.log" 2>&1
      finish
    ) >/dev/null 2>&1 &
    return 0
    ;;
  *"You are the reviewer of round"*)
    FYSHA="$(printf '%s' "${text}" | sed -n 's/.*--sha \([0-9a-f]\{40\}\).*/\1/p' | head -1)"
    FYTASK="$(printf '%s' "${text}" | sed -n 's/^.*You are the reviewer of round [0-9]* (at most [0-9]* failed rounds are allowed) of task \([A-Za-z0-9]*\)\..*$/\1/p' | head -1)"
    [ -n "${FYTASK}" ] || FYTASK="$(printf '%s' "${text}" | sed -n 's/.*of task \([A-Za-z0-9]*\)\..*/\1/p' | head -1)"
    say "REVIEWER START pwd=$(pwd) task=${FYTASK} sha=${FYSHA} lenses=$(printf '%s' "${text}" | sed -n 's/.*Look through exactly these areas, others look at the rest: \([^.]*\)\..*/\1/p' | head -1 | cut -c1-80) holds=$([ -e "__H__/reviewer-hold" ] && echo yes || echo no) files=[$(git show --stat --format= "${FYSHA}" 2>/dev/null | tr "\n" " " | cut -c1-160)]"
    (
      while [ -e "__H__/reviewer-hold" ]; do sleep 2; done
      FYURL="$(cat "__H__/url")" FYSHA="${FYSHA}" FYTASK="${FYTASK}" FYID="${FY_SESSION_ID}" bun -e 'for (let i = 1; i <= 12; i += 1) { await Bun.sleep(5000); const r = await fetch(process.env.FYURL+"/v1/rounds/"+process.env.FYTASK+"/verdict",{method:"POST",headers:{authorization:"Bearer "+process.env.FY_SESSION_TOKEN,"content-type":"application/json","x-fy-request-id":crypto.randomUUID()},body:JSON.stringify({verdict:"ready",sha:process.env.FYSHA})}); console.log("verdict try "+i+" -> "+r.status+" "+(await r.text()).slice(0,200)); if (r.status === 200) break; }' >>"__H__/acts.log" 2>&1
      finish
    ) >/dev/null 2>&1 &
    return 0
    ;;
  esac
}
printf '%s %s START args(%s)=%.50s\n' "$(date +%T)" "${FY_SESSION_ID:-?}" "$#" "$*" >>"__H__/acts.log"
act "$*"
