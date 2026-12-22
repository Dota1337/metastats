#!/usr/bin/env bash
# Laeuft im Container als Nutzer runner. /creds ist nur lesbar eingehaengt.
set -euo pipefail
cd /home/runner/actions
if [ "${1:-}" = anmelden ]; then
  # Einmalig: Anmelde-Schluessel (1 h gueltig) kommt ueber stdin, Ergebnis nach /creds.
  read -r token
  ./config.sh --unattended --replace --url "$2" --name "$3" --labels "$3" --no-default-labels --work _work --token "$token"
  install -m 600 .runner .credentials .credentials_rsaparams /creds/
  exit 0
fi
install -m 600 /creds/.runner /creds/.credentials /creds/.credentials_rsaparams .
exec ./run.sh
