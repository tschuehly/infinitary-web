#!/bin/sh
# The person path of Infinitary 0.8.15's axi-bin launcher, pointed at the
# scratch door in this folder: the same shell steps and the same curl flags.
nl='
'
here=${LAB_DIR:?}
IFS= read -r address <"$here/door.address" || :
IFS= read -r pin <"$here/door.pin" || :
pin=$(printf '%s' "$pin" | tr '_-' '/+')
while [ $((${#pin} % 4)) -ne 0 ]; do pin="$pin="; done
header=$(mktemp) || exit 1
trap 'rm -f "$header"' EXIT
printf 'x-infinitary-local-key: %s\n' "scratch" >"$header"
count=$#
while [ "$count" -gt 0 ]; do
  arg=$1
  shift
  set -- "$@" --data-urlencode "arg=$arg"
  count=$((count - 1))
done
answer=$(/usr/bin/curl -q --silent --show-error --noproxy '*' --max-time 120 \
  --insecure --pinnedpubkey "sha256//$pin" \
  -H @"$header" \
  --data-urlencode "tool=infinitary-axi" \
  --data-urlencode "bin=$0" \
  --data-urlencode "cwd=$PWD" \
  "$@" "https://$address/command" 2>&1)
code=${answer%%"$nl"*}
case $answer in
  *"$nl"*) printf '%s\n' "${answer#*"$nl"}" ;;
esac
exit "$code"
