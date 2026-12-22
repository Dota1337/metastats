#!/usr/bin/env bash
# Eigene Rechenplaetze fuer GitHub-Laeufe auf der Box (seit 22.12.2026).
#
#   metastats-gh-runner.sh bauen                        Image aus dem Box-Checkout
#   metastats-gh-runner.sh anmelden <kurz|lang> <url>   einmalig; Anmelde-Schluessel ueber stdin
#   metastats-gh-runner.sh start <kurz|lang>            ExecStart der Units
#
# Welcher Job wo laeuft: scripts/lib/runner-lanes.mjs. Abschottung: eigenes Netz,
# Nicht-Root ohne Zusatzrechte, kein docker.sock, Speicher-/CPU-Grenze. Aus dem
# Netz gesperrt sind der Metadaten-Dienst, private Netze und alle Dienste der Box
# ausser ssh (das Wochen-Tor fragt dort mit einem Schluessel mit festem Befehl).
#
# Startsperre: ist das Projekt OEFFENTLICH, startet der Platz nicht (Exit 78) —
# sonst koennte Fremdcode aus einem Pull Request auf der Box laufen.
set -euo pipefail
IMAGE=metastats-gh-runner
NET=ms-runner
BR=br-msrunner
SUBNET=172.30.77.0/24
CREDS=/var/lib/metastats-gh-runner

cmd="${1:-}"
lane="${2:-}"
if [ "$cmd" = bauen ]; then
  exec docker build --pull -t "$IMAGE" /opt/metastats-crawler/infra/hetzner/gh-runner
fi
case "$lane" in
  kurz|lang) ;;
  *) echo "Aufruf: bauen | anmelden <kurz|lang> <url> | start <kurz|lang>" >&2; exit 2 ;;
esac

repo_public() { # 0 = oeffentlich, 1 = privat, 2 = unbekannt
  local code
  code="$(curl -s -m 20 -o /dev/null -w '%{http_code}' "https://api.github.com/repos/$1" || true)"
  case "$code" in 200) return 0 ;; 404) return 1 ;; *) echo "GitHub antwortet HTTP $code"; return 2 ;; esac
}

require_private() {
  local rc=0
  repo_public "$1" || rc=$?
  if [ "$rc" = 0 ]; then echo "$1 ist oeffentlich — kein Rechenplatz auf der Box"; exit 78; fi
  if [ "$rc" = 2 ]; then echo "Sichtbarkeit von $1 unbekannt — neuer Versuch"; exit 1; fi
}

rule() { # rule <Kette> <Position> <Regel…>: einmal vorhanden
  local chain="$1" pos="$2"; shift 2
  iptables -C "$chain" "$@" 2>/dev/null || iptables -I "$chain" "$pos" "$@"
}

network() {
  docker network inspect "$NET" >/dev/null 2>&1 \
    || docker network create --subnet "$SUBNET" -o com.docker.network.bridge.name="$BR" -o com.docker.network.bridge.enable_icc=false "$NET" >/dev/null
  local dst
  for dst in 169.254.0.0/16 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10; do
    rule DOCKER-USER 1 -i "$BR" -d "$dst" -j DROP
  done
  # Dienste der Box: erst alles sperren, dann davor ssh und laufende Antworten erlauben.
  # Fehlt eine der beiden, werden beide neu gesetzt (die Reihenfolge zaehlt).
  if ! iptables -C INPUT -i "$BR" -j DROP 2>/dev/null || ! iptables -C INPUT -i "$BR" -p tcp --dport 22 -j ACCEPT 2>/dev/null; then
    iptables -D INPUT -i "$BR" -p tcp --dport 22 -j ACCEPT 2>/dev/null || true
    rule INPUT 1 -i "$BR" -j DROP
    iptables -I INPUT 1 -i "$BR" -p tcp --dport 22 -j ACCEPT
  fi
  # Ohne Wirkung waere schlimmer als kein Start.
  iptables -C INPUT -i "$BR" -j DROP && iptables -C DOCKER-USER -i "$BR" -d 169.254.0.0/16 -j DROP
}

# Node nimmt hoechstens etwa die Haelfte als eigenen Speicher (gemessen 22.12.2026:
# 792 MB bei 1536 MB). Gleiche Sammler auf der Box brauchten zuletzt bis 988 MB.
case "$lane" in kurz) mem=2048m ;; lang) mem=2560m ;; esac
LIMITS=(--network "$NET" --cap-drop ALL --security-opt no-new-privileges
  --memory "$mem" --memory-swap "$mem" --cpus 2 --cpu-shares 256
  --pids-limit 1024 --oom-score-adj 500 --log-driver none)

case "$cmd" in
  anmelden)
    url="${3:?Projekt-Adresse fehlt}"
    require_private "${url#https://github.com/}"
    network
    install -d -m 700 "$CREDS"
    install -d -m 700 -o 1001 -g 1001 "$CREDS/$lane"
    docker run --rm -i "${LIMITS[@]}" -v "$CREDS/$lane:/creds" "$IMAGE" anmelden "$url" "ms-$lane"
    ;;
  start)
    url="$(grep -oE '"gitHubUrl": *"[^"]+"' "$CREDS/$lane/.runner" | cut -d'"' -f4)"
    [ -n "$url" ] || { echo "nicht angemeldet: $lane" >&2; exit 78; }
    require_private "${url#https://github.com/}"
    network
    docker rm -f "ms-$lane" >/dev/null 2>&1 || true
    exec docker run --rm --name "ms-$lane" "${LIMITS[@]}" -v "$CREDS/$lane:/creds:ro" "$IMAGE"
    ;;
  *) echo "unbekannt: $cmd" >&2; exit 2 ;;
esac
