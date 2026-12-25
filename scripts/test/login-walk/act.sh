act() {
  text="$1"
  case "${text}" in
  *"You are the builder of round"*)
    if [ -e "__H__/commit-on" ]; then
      printf '%s builder act: pwd=%s head=%s\n' "$(date +%T)" "$(pwd)" "$(git rev-parse HEAD 2>&1)" >>"__H__/acts.log"
      git -c user.name=Invented -c user.email=invented@example.test commit --allow-empty -q -m "invented builder commit" >>"__H__/acts.log" 2>&1
      printf '%s builder act: committed head=%s\n' "$(date +%T)" "$(git rev-parse HEAD 2>&1)" >>"__H__/acts.log"
      exit 0
    fi
    ;;
  *"You are the reviewer of round"*)
    FYSHA="$(printf '%s' "${text}" | sed -n 's/.*--ready --sha \([0-9a-f]\{40\}\).*/\1/p' | head -1)"
    FYTASK="$(printf '%s' "${text}" | sed -n 's/^.*You are the reviewer of round [0-9]* of task \([A-Za-z0-9]*\)\..*$/\1/p' | head -1)"
    [ -n "${FYSHA}" ] || FYSHA="$(git rev-parse HEAD)"
    [ -n "${FYTASK}" ] || FYTASK=F1
    printf '%s reviewer act: task=%s sha=%s\n' "$(date +%T)" "${FYTASK}" "${FYSHA}" >>"__H__/acts.log"
    FYURL="$(cat "__H__/url")" FYSHA="${FYSHA}" FYTASK="${FYTASK}" bun -e 'const r=await fetch(process.env.FYURL+"/v1/rounds/"+process.env.FYTASK+"/verdict",{method:"POST",headers:{authorization:"Bearer "+process.env.FY_SESSION_TOKEN,"content-type":"application/json","x-fy-request-id":crypto.randomUUID()},body:JSON.stringify({verdict:"ready",sha:process.env.FYSHA})});console.log("verdict",r.status,await r.text())' >>"__H__/acts.log" 2>&1
    exit 0
    ;;
  esac
}
printf '%s START args(%s)=%.300s\n' "$(date +%T)" "$#" "$*" >>"__H__/acts.log"
act "$*"
