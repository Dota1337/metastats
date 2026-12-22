// Waechter fuer infra/hetzner/needrestart-*.conf (Vorfall 09.12.2026, siehe
// Kopf von needrestart-metastats-units.conf): System-Updates duerfen nur die
// Dauerdienste (Type=simple) neu starten, nie einen Einmal-Lauf. Kommt eine
// neue Unit dazu, muss sie hier ohne Zutun richtig landen — sonst rot.
//
// needrestart geht override_rc als Hash durch, der erste Treffer gewinnt,
// die Reihenfolge ist zufaellig. Deshalb darf je Unit hoechstens EIN Muster
// passen, und jede Zeile muss eine Element-Zuweisung sein.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'infra', 'hetzner');
const lies = (f) => readFileSync(join(DIR, f), 'utf8').replace(/\r\n?/g, '\n');
const RULE = /^\$nrconf\{override_rc\}\{qr\((.+)\)\}\s*=\s*0;$/;

const confFiles = readdirSync(DIR).filter((f) => /^needrestart-.+\.conf$/.test(f)).sort();
const unitFiles = readdirSync(DIR).filter((f) => /^metastats-.+\.service$/.test(f)).sort();

function rules() {
  const out = [];
  for (const file of confFiles) {
    for (const line of lies(file).split('\n').map((l) => l.trim())) {
      if (!line || line.startsWith('#')) continue;
      const m = line.match(RULE);
      assert.ok(m, `${file}: nur Element-Zuweisungen $nrconf{override_rc}{qr(...)} = 0; erlaubt, gefunden: ${line}`);
      out.push({ file, source: m[1], re: new RegExp(m[1]) });
    }
  }
  return out;
}

function unitType(file) {
  const m = lies(file).match(/^Type=(\S+)/m);
  assert.ok(m, `${file}: Type= fehlt (ohne Angabe gilt simple, das soll bewusst entschieden sein)`);
  return m[1];
}

// Rechenplaetze fuer GitHub-Laeufe (Docker): zwar Type=simple, aber der Dienst ist
// nur der statisch gebaute docker-Aufruf ohne System-Bibliotheken. Ein Neustart
// braechte nichts und wuerde einen bis zu 6 h langen Wochenlauf abbrechen.
const isContainer = (file) => /^ExecStart=\/usr\/local\/bin\/metastats-gh-runner\.sh /m.test(lies(file));
const mayRestart = (file) => unitType(file) === 'simple' && !isContainer(file);

// needrestart vergleicht mit und ohne Endung (/usr/sbin/needrestart:437-453).
const namesOf = (file) => [file, file.replace(/\.service$/, '')];

test('needrestart: Dateien vorhanden, Units gelesen', () => {
  assert.ok(confFiles.includes('needrestart-metastats-units.conf'), 'needrestart-metastats-units.conf fehlt');
  assert.ok(unitFiles.length >= 10, `nur ${unitFiles.length} Unit-Dateien gefunden`);
  const types = unitFiles.map(unitType);
  assert.ok(types.includes('simple') && types.includes('oneshot'), 'erwartet simple- und oneshot-Units');
});

test('needrestart: Einmal-Laeufe ausgenommen, Dauerdienste nicht', () => {
  const rs = rules();
  for (const file of unitFiles) {
    const simple = mayRestart(file);
    for (const name of namesOf(file)) {
      const hits = rs.filter((r) => r.re.test(name));
      if (simple) {
        assert.equal(hits.length, 0, `${name} (Type=simple) darf nicht ausgenommen sein — Sicherheits-Bibliotheken brauchen den Neustart; trifft ${hits.map((h) => h.source)}`);
      } else {
        assert.equal(hits.length, 1, `${name} muss von genau einem Muster ausgenommen sein, trifft ${hits.length}`);
      }
    }
  }
});

test('needrestart: Muster greifen nicht auf fremde Dienste', () => {
  const rs = rules().filter((r) => r.file === 'needrestart-metastats-units.conf');
  for (const name of ['ssh.service', 'cron.service', 'systemd-journald.service', 'postgresql@16-main.service', 'metastats', 'xmetastats-daily-crawl.service']) {
    assert.equal(rs.filter((r) => r.re.test(name)).length, 0, `${name} darf nicht ausgenommen sein`);
  }
});

// Gegenprobe mit echtem perl und dem Ladeweg von needrestart (eval je Datei,
// sortiert, needrestart.conf:229-233; Abgleich wie /usr/sbin/needrestart:1091).
// Ohne perl (Windows ohne Git-Bash im PATH) uebersprungen; CI hat perl.
test('needrestart: perl laedt die Dateien und entscheidet wie erwartet', (t) => {
  const names = unitFiles.flatMap(namesOf);
  const script = `
    our %nrconf;
    for my $fn (sort @ARGV) { eval do { local(@ARGV, $/) = $fn; <> }; die "Error parsing $fn: $@" if $@; }
    for my $k (keys %nrconf) { die "fremder Schluessel $k\\n" unless $k eq 'override_rc' }
    while (my $rc = <STDIN>) {
      chomp $rc; my $restart = 1; my $n = 0;
      foreach my $re (keys %{$nrconf{override_rc}}) { next unless $rc =~ /$re/; $n++; $restart = $nrconf{override_rc}->{$re}; }
      print "$rc $restart $n\\n";
    }`;
  const r = spawnSync('perl', ['-e', script, ...confFiles.map((f) => join(DIR, f))], { input: names.join('\n') + '\n', encoding: 'utf8' });
  if (r.error?.code === 'ENOENT') { t.skip('perl nicht gefunden'); return; }
  assert.equal(r.status, 0, `perl: ${r.stderr}`);
  const got = new Map(r.stdout.trim().split('\n').map((l) => { const [n, restart, hits] = l.split(' '); return [n, { restart, hits: Number(hits) }]; }));
  for (const file of unitFiles) {
    const simple = mayRestart(file);
    for (const name of namesOf(file)) {
      const g = got.get(name);
      assert.ok(g, `perl hat ${name} nicht bewertet`);
      assert.equal(g.restart, simple ? '1' : '0', `${name}: perl entscheidet Neustart=${g.restart}`);
      assert.ok(g.hits <= 1, `${name}: ${g.hits} Muster treffen`);
    }
  }
});
