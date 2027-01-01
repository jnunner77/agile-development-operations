#!/usr/bin/env bash
# The monthly traffic limit: counts the web traffic this server sends and, past the limit, marks it
# so Boards and the binder let only administrators in and Caddy closes BC roads. It only counts:
# nothing here ever blocks or drops traffic. Installed by deploy/ops/install.sh as the
# nunner-traffic service; see deploy/ops/README.md.
#
#   sudo deploy/ops/traffic.sh --status        what has been used this month
#   sudo deploy/ops/traffic.sh --lift          let everyone back in for one more limit's worth
#   sudo deploy/ops/traffic.sh --set-used GIB  set this month's figure (starting it, or testing)
#   deploy/ops/traffic.sh --once | --loop      count once, or every 10 seconds (the service)
#   sudo deploy/ops/traffic.sh --remove        stop counting and let everyone in
#
# Bytes are counted by two iptables rules without a target on what leaves from ports 80 and 443
# (what Caddy sends, compressed and encrypted, refusals included), so copies to Cloud Storage and
# other outgoing traffic aren't counted. Months are US Pacific time, as Google bills them.
# Only IPv4 is counted: the server has no public IPv6 address, and nightly.sh says so if it ever
# gets one.
#
# In NUNNER_TRAFFIC_DIR (default /var/lib/nunner-traffic):
#   state/usage.json  the figures, read by the apps (never written by them)
#   state/over        exists only while past the limit (Caddy looks for it)
#   control/settings  limit_gib, lifted_month and lifted_at; written by Boards (the container's user)
#   counter           the last raw count and boot id (root only)
set -uo pipefail
umask 022

DIR="${NUNNER_TRAFFIC_DIR:-/var/lib/nunner-traffic}"
BOOT_ID_FILE="${NUNNER_BOOT_ID_FILE:-/proc/sys/kernel/random/boot_id}"
CONFIG="${NUNNER_OPS_CONFIG:-$HOME/.config/nunner-ops.env}"
CHAIN=NUNNER_OUT
GIB=1073741824
DEFAULT_LIMIT_GIB=20
PING_EVERY=43200 # 12 hours
LAST_ERROR=""

# Reported once until it changes, so a lasting fault doesn't fill the journal every 10 seconds.
error() {
  [ "$*" = "$LAST_ERROR" ] || echo "ERROR: $*" >&2
  LAST_ERROR="$*"
}

gib() { awk -v b="$1" -v g="$GIB" 'BEGIN { printf "%.1f", b / g }'; }
month_now() { TZ=America/Los_Angeles date +%Y-%m; }

# Written elsewhere in $DIR (which only root can write) and renamed into place, so a reader sees
# the old file or the new one, and a link planted in control/ is replaced rather than followed.
write_file() { # path content [owner]
  local tmp
  tmp=$(mktemp "$DIR/.tmp.XXXXXX") || return 1
  printf '%s\n' "$2" >"$tmp" && chmod 644 "$tmp" || { rm -f "$tmp"; return 1; }
  [ -z "${3:-}" ] || chown "$3" "$tmp" 2>/dev/null || true
  mv -fT "$tmp" "$1" || { rm -f "$tmp"; return 1; }
}

prepare() {
  mkdir -p "$DIR/state" "$DIR/control" || return 1
  chmod 755 "$DIR" "$DIR/state" "$DIR/control"
  # Docker creates missing folders as root; Boards (user 1000) writes its settings here.
  chown 1000:1000 "$DIR/control" 2>/dev/null || true
}

# ---- counting ----------------------------------------------------------------------------------
default_interface() {
  ip -4 route show default | awk '{ for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit } }'
}

rule() { # chain rule...: add it unless it's there
  local chain=$1
  shift
  iptables -w -t mangle -C "$chain" "$@" 2>/dev/null || iptables -w -t mangle -A "$chain" "$@"
}

ensure_rules() {
  local if
  if=$(default_interface)
  [ -n "$if" ] || { error "no default network interface"; return 1; }
  iptables -w -t mangle -nL "$CHAIN" >/dev/null 2>&1 || iptables -w -t mangle -N "$CHAIN" || return 1
  rule POSTROUTING -o "$if" -j "$CHAIN" &&
    rule "$CHAIN" -p tcp -m multiport --sports 80,443 &&
    rule "$CHAIN" -p udp --sport 443
}

# usage.json's fields, by strict patterns.
published() { # field
  sed -n "s/.*\"$1\":\"\{0,1\}\([0-9A-Za-z:.-]*\)\"\{0,1\}[,}].*/\1/p" "$DIR/state/usage.json" 2>/dev/null | head -1
}

used_so_far() { # month -> bytes counted in it
  local used
  used=$(published usedBytes)
  if [ "$(published month)" = "$1" ] && [[ "$used" =~ ^[0-9]{1,18}$ ]]; then echo "$((10#$used))"; else echo 0; fi
}

# Adds what was sent since the last count to this month's figure, into USED.
count() {
  local now boot last last_boot delta
  ensure_rules || { error "couldn't set up the counting rules (iptables)"; return 1; }
  now=$(iptables -w -t mangle -nvxL "$CHAIN" | awk 'NR > 2 { s += $2 } END { printf "%.0f", s }') ||
    { error "couldn't read the counting rules"; return 1; }
  [[ "$now" =~ ^[0-9]{1,18}$ ]] || { error "couldn't read the counting rules"; return 1; }
  boot=$(cat "$BOOT_ID_FILE" 2>/dev/null)
  read -r last last_boot 2>/dev/null <"$DIR/counter" || true
  # After a reboot, or when the rules were made again, the counter starts from zero.
  if [[ "${last:-}" =~ ^[0-9]{1,18}$ ]] && [ "${last_boot:-}" = "$boot" ] && [ "$now" -ge "$last" ]; then
    delta=$((now - last))
  else
    delta=$now
  fi
  write_file "$DIR/counter" "$now $boot" || { error "couldn't write $DIR/counter"; return 1; }
  chmod 600 "$DIR/counter"
  # 5% more for the packet headers the kernel doesn't count on packets it sends merged.
  USED=$((USED + delta + delta / 20))
}

# ---- settings and the decision -----------------------------------------------------------------
setting() { # key pattern
  # The container writes this folder and could swap the file at any moment, so the checks are made
  # by the open itself: a link isn't followed, a pipe isn't waited for, and only a little is read.
  timeout 5 dd if="$DIR/control/settings" iflag=nofollow,nonblock bs=4096 count=1 2>/dev/null |
    sed -n "s/^$1=\($2\)\$/\1/p" | tail -1
}

read_settings() {
  LIMIT_GIB=$(setting limit_gib '[0-9]\{1,3\}')
  [ -n "$LIMIT_GIB" ] && [ "$((10#$LIMIT_GIB))" -ge 1 ] && [ "$((10#$LIMIT_GIB))" -le 500 ] || LIMIT_GIB=$DEFAULT_LIMIT_GIB
  LIMIT_GIB=$((10#$LIMIT_GIB))
  LIFTED_MONTH=$(setting lifted_month '[0-9]\{4\}-[0-9]\{2\}')
  LIFTED_AT=$(setting lifted_at '[0-9]\{1,18\}')
}

# The limit in force, into LIMIT: after a lift this month, one more limit past what had been used.
effective_limit() { # month
  local at
  LIMIT=$((LIMIT_GIB * GIB))
  [ "$LIFTED_MONTH" = "$1" ] && [ -n "$LIFTED_AT" ] || return 0
  at=$((10#$LIFTED_AT))
  [ "$at" -le "$USED" ] || at=$USED
  [ $((at + LIMIT_GIB * GIB)) -le "$LIMIT" ] || LIMIT=$((at + LIMIT_GIB * GIB))
}

publish() { # month checked-at
  local over=false was=false
  [ -e "$DIR/state/over" ] && was=true
  [ "$USED" -ge "$LIMIT" ] && over=true
  write_file "$DIR/state/usage.json" \
    "{\"month\":\"$1\",\"usedBytes\":$USED,\"limitBytes\":$LIMIT,\"over\":$over,\"checkedAt\":\"$2\"}" ||
    { error "couldn't write $DIR/state/usage.json"; return 1; }
  if [ $over = true ]; then
    [ -e "$DIR/state/over" ] || write_file "$DIR/state/over" "$1" || return 1
  else
    rm -f "$DIR/state/over"
  fi
  [ $over = "$was" ] && return 0
  if [ $over = true ]; then echo "past the traffic limit ($(gib "$USED") of $(gib "$LIMIT") GiB): only administrators are let in"
  else echo "under the traffic limit again ($(gib "$USED") of $(gib "$LIMIT") GiB): everyone is let in"; fi
}

# ---- healthchecks.io ---------------------------------------------------------------------------
# Read, not sourced: this runs as root and the file belongs to the user who ran install.sh.
config_value() { # key
  local value=""
  [ -f "$CONFIG" ] && value=$(sed -n "s/^$1=//p" "$CONFIG" | tail -1 | sed -e 's/^["'\'']//' -e 's/["'\'']$//')
  echo "$value"
}

# The <prefix>-traffic check: ok below the limit, fail past it; when that changes and every 12 hours.
ping_if_due() {
  local key prefix url over=ok at="" last="" now
  key=$(config_value HC_PING_KEY)
  [ -n "$key" ] || return 0
  [ -e "$DIR/state/over" ] && over=fail
  now=$(date +%s)
  read -r at last 2>/dev/null <"$DIR/pinged" || true
  [[ "$at" =~ ^[0-9]+$ ]] && [ "$last" = "$over" ] && [ $((now - at)) -lt $PING_EVERY ] && return 0
  prefix=$(config_value HC_PREFIX)
  url=$(config_value HC_URL)
  url="${url:-https://hc-ping.com}/$key/${prefix:-nunner}-traffic"
  [ $over = ok ] || url="$url/fail"
  write_file "$DIR/pinged" "$now $over"
  # In the background, without the lock, so counting never waits.
  { curl -fsS -m 15 --retry 3 -o /dev/null --data-binary "traffic: $(gib "$USED") of $(gib "$LIMIT") GiB this month" "$url?create=1" ||
    echo "couldn't reach healthchecks.io" >&2; } 9>&- &
}

# ---- commands ----------------------------------------------------------------------------------
locked() { # command args...: one change of the state at a time
  exec 9>"$DIR/lock" || return 1
  flock -w 60 9 || { error "another traffic.sh holds $DIR/lock"; return 1; }
  "$@"
  local status=$?
  flock -u 9
  return $status
}

# One count and decision. When counting fails, the month, figure and time stay as they were (so they
# show as old, and a new month doesn't let everyone in), and settings changed meanwhile still apply.
tick() { # [set-used-bytes] [lift]
  local month checked counted=0
  prepare || return 1
  month=$(month_now)
  USED=$(used_so_far "$month")
  checked=$(published checkedAt)
  if count; then
    counted=1
    checked=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    LAST_ERROR=""
  elif [ -z "${1:-}" ] && [[ "$(published month)" =~ ^[0-9]{4}-[0-9]{2}$ ]]; then
    # A figure set by hand is this month's; otherwise the month only changes after a count.
    month=$(published month)
    USED=$(used_so_far "$month")
  fi
  [ -z "${1:-}" ] || USED=$1
  read_settings
  if [ "${2:-}" = lift ]; then
    LIFTED_MONTH=$month
    LIFTED_AT=$USED
    write_file "$DIR/control/settings" "limit_gib=$LIMIT_GIB
lifted_month=$month
lifted_at=$USED" 1000:1000 || { error "couldn't write $DIR/control/settings"; return 1; }
  fi
  effective_limit "$month"
  publish "$month" "${checked:-1970-01-01T00:00:00Z}" || return 1
  # Only after a count: when counting fails the pings stop, and healthchecks.io emails about that.
  [ $counted = 1 ] && ping_if_due
  [ $counted = 1 ]
}

status() {
  if [ ! -f "$DIR/state/usage.json" ]; then
    echo "Traffic isn't being counted (no $DIR/state/usage.json)."
    return 1
  fi
  echo "month:        $(published month)"
  echo "used:         $(gib "$(published usedBytes)") GiB"
  echo "limit:        $(gib "$(published limitBytes)") GiB"
  echo "past limit:   $(published over)"
  echo "last counted: $(published checkedAt)"
}

remove() {
  local spec
  # Every jump to the chain, whichever interface it was made for.
  while read -r spec; do
    # shellcheck disable=SC2086
    [ -z "$spec" ] || iptables -w -t mangle -D $spec 2>/dev/null || true
  done < <(iptables -w -t mangle -S POSTROUTING 2>/dev/null | sed -n "s/^-A \(.* -j $CHAIN\)\$/\1/p")
  iptables -w -t mangle -F "$CHAIN" 2>/dev/null || true
  iptables -w -t mangle -X "$CHAIN" 2>/dev/null || true
  # The folders stay: running containers have them mounted.
  rm -f "$DIR/state/usage.json" "$DIR/state/over" "$DIR/counter" "$DIR/pinged"
  echo "Stopped counting traffic; everyone is let in."
}

loop() {
  local self started
  self=${BASH_SOURCE[0]}
  started=$(stat -c %Y "$self")
  while :; do
    locked tick
    sleep 10
    # After an update, exit so that systemd starts the new version.
    [ "$(stat -c %Y "$self" 2>/dev/null)" = "$started" ] || return 0
  done
}

usage() {
  echo "Usage: traffic.sh --loop | --once | --status | --lift | --set-used GIB | --remove" >&2
  return 2
}

main() {
  local status=0 bytes
  case "${1:-}" in
  --loop) prepare && loop || status=$? ;;
  --once) prepare && locked tick || status=$? ;;
  --status) status || status=$? ;;
  --lift) prepare && locked tick "" lift || status=$? ;;
  --set-used)
    [[ "${2:-}" =~ ^[0-9]{1,4}(\.[0-9]{1,3})?$ ]] || { usage; return; }
    bytes=$(awk -v g="$2" -v u="$GIB" 'BEGIN { printf "%.0f", g * u }')
    prepare && locked tick "$bytes" || status=$? ;;
  --remove) prepare && locked remove || status=$? ;;
  *) usage || status=$? ;;
  esac
  wait # for a ping still being sent
  return $status
}

main "$@"; exit
