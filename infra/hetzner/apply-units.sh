#!/usr/bin/env bash
# Rollt versionierte Unit-Files nach /etc/systemd/system aus.
#
# Warum es dieses Script gibt: deploy-hetzner.yml deployt NUR den Code nach
# /opt/metastats-crawler. Unit-Files stehen zwar im Repo, werden aber von
# nichts automatisch ausgerollt — bis 2026-08-14 war "scp von Hand" der
# dokumentierte Weg, und entsprechend driftete die Box vom Repo weg.
#
# Aufruf (lokal, nicht auf der Box):
#   infra/hetzner/apply-units.sh metastats-health metastats-contracts
#   infra/hetzner/apply-units.sh --all
#   DRY=1 infra/hetzner/apply-units.sh --all      # nur diffen, nichts schreiben
#
# Das Script macht bewusst KEIN restart. `daemon-reload` allein beruehrt
# keinen laufenden Prozess (systemd wendet Sandbox-Optionen beim Start an),
# und genau das ist gewollt: metastats-marketvalue-snapshot und
# metastats-daily-crawl duerfen mitten im Lauf nicht neu gestartet werden.
# Wer eine Aenderung sofort scharf braucht, startet die Unit selbst — nach
# Blick auf `systemctl is-active`.

set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
# Keine eingebaute Adresse (oeffentliches Repo): HETZNER_HOST, sonst der Host
# aus HETZNER_REFRESH_URL in .env.local.
HOST="${HETZNER_HOST:-}"
if [ -z "$HOST" ] && [ -f "$DIR/../../.env.local" ]; then
  HOST="$(sed -n -E 's#^HETZNER_REFRESH_URL=["'\'']?https?://([^:/"'\'']+).*#\1#p' "$DIR/../../.env.local" | head -n 1)"
fi
if [ -z "$HOST" ]; then
  echo "HETZNER_HOST fehlt (oder HETZNER_REFRESH_URL in .env.local)" >&2
  exit 2
fi
SSH="ssh -o BatchMode=yes root@${HOST}"

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <unit> [unit...] | --all" >&2
  exit 2
fi

ALL=0
if [ "$1" = "--all" ]; then
  ALL=1
  units=()
  for f in "$DIR"/metastats-*.service "$DIR"/metastats-*.timer; do
    [ -e "$f" ] || continue
    units+=("$(basename "$f")")
  done
else
  units=()
  for u in "$@"; do
    case "$u" in *.service|*.timer) units+=("$u");; *) units+=("$u.service");; esac
  done
fi

# Hilfsskripte, die eine Unit per ExecStart aus /usr/local/bin startet, liegen
# ebenfalls im Repo (infra/hetzner/metastats-*.sh) und wurden bis 24.10.2026
# nicht mitgeschrieben — Box und Repo stimmten nur zufaellig ueberein
# (Sicherheitsdurchsicht, unausgerollte-hilfsskripte). Jetzt: vergleichen,
# Sicherung, Syntaxpruefung, dann ATOMAR per mv ersetzen. Ein `cat >` auf die
# laufende Datei wuerde ein Skript zerschiessen, das bash gerade ausfuehrt.
helpers_changed=0
helpers_seen=" "
# Ein Hilfsskript: vergleichen, Sicherung, Syntaxpruefung, atomar ersetzen.
# Jedes Skript nur einmal je Lauf (mehrere Units koennen dasselbe starten).
apply_helper_file() {
  local name="$1" h local_h remote_sum local_sum
  case "$helpers_seen" in *" $name "*) return 0 ;; esac
  helpers_seen="$helpers_seen$name "
  h="/usr/local/bin/$name"
  local_h="$DIR/$name"
  local_sum="$(sed 's/\r$//' "$local_h" | sha1sum | cut -d' ' -f1)"
  remote_sum="$($SSH "sha1sum $h 2>/dev/null | cut -d' ' -f1" || true)"
  if [ "$local_sum" = "$remote_sum" ]; then
    echo "== $name: identisch"
    return 0
  fi
  echo "== $name: weicht ab"
  diff <($SSH "cat $h 2>/dev/null || true") <(sed 's/\r$//' "$local_h") || true
  if [ -n "${DRY:-}" ]; then return 0; fi
  $SSH "mkdir -p /root/unit-backups && { test -f $h && cp -a $h /root/unit-backups/$name.\$(date +%Y%m%d-%H%M%S) || true; }"
  sed 's/\r$//' "$local_h" | $SSH "set -e; umask 022; t=/usr/local/bin/.$name.new; cat > \$t; bash -n \$t; chmod 0755 \$t; mv -f \$t $h"
  helpers_changed=$((helpers_changed + 1))
}
apply_helpers() {
  local unit_file="$1" h name
  for h in $(sed 's/\r$//' "$unit_file" | grep -E '^Exec' | grep -oE '/usr/local/bin/metastats-[A-Za-z0-9._-]+\.sh' | sort -u); do
    name="$(basename "$h")"
    if [ ! -f "$DIR/$name" ]; then
      echo "!! $name: von $(basename "$unit_file") gestartet, aber nicht im Repo" >&2
      continue
    fi
    apply_helper_file "$name"
  done
}

# Systemdateien ausserhalb von /etc/systemd/system, die Units brauchen:
# vergleichen, Sicherung, pruefen, ATOMAR per mv ersetzen, danach Nachlauf.
#   apply_sysfile <Repo-Datei> <Ziel> <Pruefbefehl mit {} fuer die neue Datei | -> <Nachlauf | ->
# Pruefbefehl und Nachlauf laufen auf der Box. Kein Neustart (siehe Kopf).
apply_sysfile() {
  local src="$DIR/$1" dst="$2" check="$3" post="$4" name tmp
  name="$(basename "$dst")"
  tmp="$(dirname "$dst")/.$name.new"
  [ -f "$src" ] || return 0
  if [ "$(sed 's/\r$//' "$src" | sha1sum | cut -d' ' -f1)" = "$($SSH "sha1sum $dst 2>/dev/null | cut -d' ' -f1" || true)" ]; then
    echo "== $name: identisch"
    return 0
  fi
  echo "== $name: weicht ab"
  diff <($SSH "cat $dst 2>/dev/null || true") <(sed 's/\r$//' "$src") || true
  if [ -n "${DRY:-}" ]; then return 0; fi
  $SSH "mkdir -p /root/unit-backups && { test -f $dst && cp -a $dst /root/unit-backups/$name.\$(date +%Y%m%d-%H%M%S) || true; }"
  sed 's/\r$//' "$src" | $SSH "set -e; umask 022; mkdir -p $(dirname "$dst"); cat > $tmp"
  if [ "$check" != "-" ] && ! $SSH "${check//\{\}/$tmp}"; then
    $SSH "rm -f $tmp"
    echo "!! $name: Pruefung fehlgeschlagen, nichts ersetzt" >&2
    return 1
  fi
  $SSH "mv -f $tmp $dst"
  if [ "$post" != "-" ]; then $SSH "$post"; fi
}

# Feste Dienst-Nutzer vor den Units anlegen — eine Unit mit User=metastats-api
# startet sonst nicht (Exit 217/USER). systemd-sysusers ist idempotent.
apply_sysfile sysusers-metastats.conf /etc/sysusers.d/metastats.conf - "systemd-sysusers /etc/sysusers.d/metastats.conf"

# needrestart-Ausnahmen (System-Updates starten weder Postgres noch unsere
# Einmal-Laeufe neu). Pruefung: die Datei so laden, wie needrestart es tut
# (eval, needrestart.conf:229-233). Ein Ladefehler laesst needrestart komplett
# abbrechen, und der apt-Hook schluckt das still (`|| true`) — dann starteten
# auch ssh und refresh-api nicht mehr neu. Erlaubt ist nur override_rc.
# Kein Nachlauf: needrestart liest conf.d bei jedem Aufruf neu.
NR_CHECK='perl -e '\''our %nrconf; my $fn = shift; eval do { local(@ARGV, $/) = $fn; <> }; die "needrestart-Datei nicht ladbar: $@" if $@; for my $k (keys %nrconf) { die "fremder Schluessel $k\n" unless $k eq "override_rc" } print "   Ladeprobe ok\n";'\'' {}'
apply_sysfile needrestart-metastats-no-pg.conf /etc/needrestart/conf.d/metastats-no-pg.conf "$NR_CHECK" -
apply_sysfile needrestart-metastats-units.conf /etc/needrestart/conf.d/metastats-units.conf "$NR_CHECK" -

changed=0
masked=" "
for u in "${units[@]}"; do
  local_file="$DIR/$u"
  if [ ! -f "$local_file" ]; then
    echo "!! $u: nicht im Repo" >&2
    exit 1
  fi
  # Maskierte Units sind Symlinks auf /dev/null. Ein `cat >` darauf schreibt
  # ins Nichts, die Datei sieht danach weiter leer aus — das Script wuerde also
  # bei jedem Lauf Drift melden und nichts erreichen. metastats-crawler.timer
  # ist genau dieser Fall (stillgelegt 2026-08-02).
  if $SSH "test -L /etc/systemd/system/$u && [ \"\$(readlink -f /etc/systemd/system/$u)\" = /dev/null ]"; then
    echo "== $u: maskiert, uebersprungen"
    masked="$masked$u "
    continue
  fi
  # Vor dem Unit-Vergleich: auch bei identischer Unit kann das Skript abweichen.
  apply_helpers "$local_file"
  remote="$($SSH "cat /etc/systemd/system/$u 2>/dev/null || true")"
  if [ "$(sed 's/\r$//' "$local_file")" = "$(printf '%s\n' "$remote" | sed 's/\r$//')" ]; then
    echo "== $u: identisch"
    continue
  fi
  echo "== $u: weicht ab"
  diff <(printf '%s\n' "$remote" | sed 's/\r$//') <(sed 's/\r$//' "$local_file") || true
  if [ -n "${DRY:-}" ]; then continue; fi
  # Backup mit Zeitstempel, damit der Rollback ohne Repo-Zugriff geht.
  $SSH "test -f /etc/systemd/system/$u && cp -a /etc/systemd/system/$u /root/unit-backups/$u.\$(date +%Y%m%d-%H%M%S) || true" \
    || $SSH "mkdir -p /root/unit-backups && test -f /etc/systemd/system/$u && cp -a /etc/systemd/system/$u /root/unit-backups/$u.\$(date +%Y%m%d-%H%M%S) || true"
  # Atomar: tmp + mv. Ein daemon-reload (auch ein fremder) mitten in einem
  # `cat >` saehe sonst eine halbe Unit. Dateien mit Punkt vorn und Endung
  # .new liest systemd nicht.
  sed 's/\r$//' "$local_file" | $SSH "set -e; umask 022; cat > /etc/systemd/system/.$u.new; mv -f /etc/systemd/system/.$u.new /etc/systemd/system/$u"
  changed=$((changed + 1))
done

# --all: auch Hilfsskripte, die keine Unit startet. Seit 10.12.2026 starten
# Timer-Units pg-backup, pg-prune und supa-oldset-prune (vorher cron), ihre
# Skripte kommen also schon ueber apply_helpers mit der Unit. Der Vertrag
# box/dienst-dateien vergleicht alle metastats-*.sh.
if [ "$ALL" = 1 ]; then
  for f in "$DIR"/metastats-*.sh; do
    [ -e "$f" ] || continue
    apply_helper_file "$(basename "$f")"
  done
fi

if [ "$changed" -gt 0 ]; then
  $SSH 'systemctl daemon-reload'
  echo "-- daemon-reload ausgefuehrt ($changed Unit(s) geschrieben)"
  for u in "${units[@]}"; do
    # Maskierte Units meldet verify immer ("is masked") — kein Befund.
    case "$masked" in *" $u "*) continue ;; esac
    $SSH "systemd-analyze verify /etc/systemd/system/$u" || echo "!! $u: verify meldet etwas (siehe oben)"
  done
else
  echo "-- nichts geaendert, kein daemon-reload noetig"
fi
if [ "$helpers_changed" -gt 0 ]; then
  echo "-- $helpers_changed Hilfsskript(e) ersetzt (Sicherung unter /root/unit-backups/, greift beim naechsten Start)"
fi
