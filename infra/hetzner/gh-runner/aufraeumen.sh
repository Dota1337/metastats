#!/usr/bin/env bash
# Vor jedem Job (ACTIONS_RUNNER_HOOK_JOB_STARTED): nichts vom letzten Lauf uebrig
# lassen — Arbeitsordner samt halb fertigem Rebase, ssh-Schluessel, /tmp, Git- und
# gh-Einstellungen. Stehen bleiben npm-Zwischenspeicher, Node und der
# Liquipedia-Schutz (Sperrzeit nach 429, scripts/lib/liquipedia-tft.mjs).
set -uo pipefail
ws="${GITHUB_WORKSPACE:-}"
case "$ws" in
  /home/runner/actions/_work/?*) [ -d "$ws" ] && find "$ws" -mindepth 1 -delete ;;
  *) echo "Arbeitsordner unerwartet: '$ws'"; exit 1 ;;
esac
rm -rf /home/runner/.ssh /home/runner/.gitconfig /home/runner/.config
find /tmp -mindepth 1 -maxdepth 1 ! -name 'metastats-liquipedia-*' -exec rm -rf {} + 2>/dev/null
if [ -n "$(ls -A "$ws" 2>/dev/null)" ]; then echo "Arbeitsordner nicht leer"; exit 1; fi
echo "Rechenplatz aufgeraeumt, frei: $(df -h --output=avail /home/runner | tail -1 | tr -d ' ')"
