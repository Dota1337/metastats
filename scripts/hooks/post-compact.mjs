#!/usr/bin/env node
// PostCompact-Hook — seit Runde 12 (10.12.2026) bewusst leer.
//
// Bis dahin spielte er nach jedem Compact Kernregeln und Plan ein. Seine
// Ausgabe kam nie im Kontext an: Sitzung c2d0d0e5 hatte 14 Compacts, im
// Sitzungsprotokoll 24 SessionStart- und 48 UserPromptSubmit-Eintraege, aber 0
// von PostCompact. Die Begruendung „die Freigabe darf den Compact ueberleben,
// weil der Plan zurueckkommt" (APPROVAL_SURVIVES_COMPACT) stimmte damit nicht.
//
// Was er tun sollte, macht jetzt session-start.mjs mit source="compact" — der
// laeuft beim Compact ebenfalls und seine Ausgabe kommt an: Kernregeln,
// Freigabe-Hinweis und der Plan-Teil des laufenden Themas, gedeckelt auf die
// Zustellgrenze.
//
// Die Registrierung bleibt (hooks.json, ERWARTETE_HOOKS in session-start.mjs):
// falls eine spaetere Claude-Code-Version die PostCompact-Ausgabe zustellt,
// ist hier der Platz dafuer, ohne Einstellungen anzufassen.
process.exit(0);
