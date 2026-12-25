act() {
  text="$1"
  case "${text}" in
  *"You are the builder of round"*)
    # Scene B: the builder of the second loop ends in the FIRST SECOND, without a commit.
    if [ -e "__H__/instant-task" ]; then
      case "${text}" in
      *"of task $(cat "__H__/instant-task")."*)
        printf '%s scene B builder (task %s) ends at once\n' "$(date +%T)" "$(cat "__H__/instant-task")" >>"__H__/acts.log"
        exit 0
        ;;
      esac
    fi
    # Scene A: the builder of the limit loop works about 30 s, commits, exits (only once the walk says so).
    if [ -e "__H__/commit-on" ]; then
      printf '%s scene A builder works 30 s: pwd=%s\n' "$(date +%T)" "$(pwd)" >>"__H__/acts.log"
      # Like a real program: show the box and accept the message AT ONCE (this function returns), do the 30 s in the background, commit, then end.
      FYP=$$
      trap 'if [ -e "__H__/b-done-'"$FYP"'" ]; then exit 0; fi; printf "%s scene A builder got a signal and ends\n" "$(date +%T)" >>"__H__/acts.log"; exit 1' TERM HUP INT
      (
        for s in 1 2 3 4 5 6; do sleep 5; printf '%s scene A builder still working (%s of 6)\n' "$(date +%T)" "$s" >>"__H__/acts.log"; done
        git -c user.name=Invented -c user.email=invented@example.test commit --allow-empty -q -m "invented builder commit" >>"__H__/acts.log" 2>&1
        printf '%s scene A builder committed head=%s\n' "$(date +%T)" "$(git rev-parse HEAD 2>&1)" >>"__H__/acts.log"
        : >"__H__/b-done-$FYP"
        [ "${FYP:-0}" -gt 1 ] && kill -9 "$FYP"
      ) >/dev/null 2>&1 &
      return 0
    fi
    # A builder that has not been told to commit leaves an UNSAVED file in its folder (checked after the limit stop).
    printf 'unsaved work of the made-up builder\n' >"$(pwd)/unsaved-note.txt"
    return 0
    ;;
  *"You are the reviewer of round"*)
    if [ -e "__H__/reviewer-hold" ]; then printf '%s reviewer HOLDS (no verdict) task text=%.80s\n' "$(date +%T)" "${text}" >>"__H__/acts.log"; return 0; fi
    FYSHA="$(printf '%s' "${text}" | sed -n 's/.*--ready --sha \([0-9a-f]\{40\}\).*/\1/p' | head -1)"
    FYTASK="$(printf '%s' "${text}" | sed -n 's/^.*You are the reviewer of round [0-9]* of task \([A-Za-z0-9]*\)\..*$/\1/p' | head -1)"
    [ -n "${FYSHA}" ] || FYSHA="$(git rev-parse HEAD)"
    [ -n "${FYTASK}" ] || FYTASK="$(cat "__H__/main-task")"
    printf '%s reviewer act: task=%s sha=%s\n' "$(date +%T)" "${FYTASK}" "${FYSHA}" >>"__H__/acts.log"
    # Like a real program: show the box at once, then speak in the background once the daemon has recorded the seat (a verdict sent in the first second is refused 403: the role row is written after the start answered), retry until it is accepted, then end.
    FYP=$$
    (
      FYURL="$(cat "__H__/url")" FYSHA="${FYSHA}" FYTASK="${FYTASK}" bun -e 'for (let i = 1; i <= 12; i += 1) { await Bun.sleep(5000); const r = await fetch(process.env.FYURL+"/v1/rounds/"+process.env.FYTASK+"/verdict",{method:"POST",headers:{authorization:"Bearer "+process.env.FY_SESSION_TOKEN,"content-type":"application/json","x-fy-request-id":crypto.randomUUID()},body:JSON.stringify({verdict:"ready",sha:process.env.FYSHA})}); console.log("verdict try "+i+" -> "+r.status+" "+(await r.text())); if (r.status === 200) break; }' >>"__H__/acts.log" 2>&1
      sleep 3
      [ "${FYP:-0}" -gt 1 ] && kill -9 "$FYP"
    ) >/dev/null 2>&1 &
    return 0
    ;;
  esac
}
printf '%s START args(%s)=%.300s\n' "$(date +%T)" "$#" "$*" >>"__H__/acts.log"
act "$*"
