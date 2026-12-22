#!/usr/bin/env bash
# Fester Befehl des Schluessels BOX_STATUS_KEY (authorized_keys: restrict,command=…).
# Die Wochenlaeufe fragen damit, ob der Marktwert-Lauf gerade arbeitet und in
# welcher Region (scripts/weekly-crawl-gate.mjs, boxState). Was der Aufrufer
# mitschickt, wird nicht ausgefuehrt. Ausgabe: Zustand, dann „region xy:“.
unit=metastats-lol-marketvalue.service
systemctl is-active "$unit"
inv="$(systemctl show -p InvocationID --value "$unit")"
if [ -n "$inv" ]; then
  journalctl "_SYSTEMD_INVOCATION_ID=$inv" -o cat --no-pager | grep -o 'region [a-z0-9]*:' | tail -1
fi
exit 0
