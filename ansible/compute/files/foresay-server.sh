#!/bin/sh
# foresay-server: hands a reading of Foresay to the compute server, which reads up to 24 pages at once, and brings back what it found.
#   foresay-server submit <name> <commit, pushed, 40 characters> --only <pages> --before <name of a pass there> | --full "<why>" [--also <set, such as wide-set-1>], then [--first "<why>"]
#     --first puts the pass ahead of what waits; nothing that runs is stopped. A full pass is first by itself, a repeat of the same commit and pages is last. A pass waits for its --before, so give both --first
#   foresay-server status [name] | log <name> | fetch <name> > <file>.tar.gz
#   foresay-server wait <name>     ends when the pass has ended, with its exit status
#   foresay-server keep <name> "<why>" | release <name>     a pass that is kept is not removed however old it is. The server removes old passes' readings (foresay_tidy.py there)
#   foresay-server recording <pass> <page> [<browser version>] [--large] > <file>.tar.gz     one page's recording of a finished pass. The size is said first; over 256 MiB it needs --large
#     Replay what came, the second command from a checkout of announcement-emulator:
#       tar -xzf <file>.tar.gz -C ~/.local/share/a11ign/dev-loop/readings
#       python3 middleware/agreement/compare_replays.py <base> [<other>] --recordings recording-<pass>-<page>:<page>
#     It holds third parties' pages: it stays under ~/.local/share/a11ign and is never committed (ADR 0047).
[ $# -gt 0 ] || { sed -n 2,12p "$0" >&2; exit 2; }
host=$(cat "$HOME/.config/a11ign/compute-server") || exit 2
ask() { ssh -n -i "$HOME/.ssh/foresay-submit_ed25519" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 "foresay@$host" "$1"; }
quoted() { for each in "$@"; do printf "'%s' " "$(printf %s "$each" | sed "s/'/'\\\\''/g")"; done; }
if [ "$1" != wait ]; then ask "$(quoted "$@")"; exit; fi
while :; do      # an unreachable server is asked again: the pass goes on there
  state=$(ask "$(quoted status "$2")"); known=$?
  case "$state" in *'"state": "done"'*) echo "$state"; exit 0 ;; *'"state": "failed"'*) echo "$state"; exit 1 ;; esac
  [ "$known" = 0 ] || [ "$known" = 255 ] || exit "$known"
  sleep 20
done
