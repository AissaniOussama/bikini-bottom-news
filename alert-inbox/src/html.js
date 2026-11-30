'use strict';

// Erzeugt die HTML-Übersicht. Alle Werte aus den Alerts sind fremde Eingaben
// und laufen ohne Ausnahme durch escapeHtml.

const ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;'
};

function escapeHtml(value) {
  if (value === undefined || value === null) {
    return '';
  }
  return String(value).replace(/[&<>"'`]/g, (ch) => ESCAPES[ch]);
}

const timeFormat = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit'
});

function formatTime(iso) {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return timeFormat.format(date);
}

// Feste CSS-Klassen, damit nie ein fremder Wert in ein Attribut gelangt.
function statusClass(status) {
  if (status === 'firing') {
    return 'firing';
  }
  if (status === 'resolved') {
    return 'resolved';
  }
  return 'unknown';
}

function statusLabel(status) {
  if (status === 'firing') {
    return 'firing (aktiv)';
  }
  if (status === 'resolved') {
    return 'resolved (behoben)';
  }
  return 'unbekannt';
}

function severityClass(severity) {
  if (severity === 'critical') {
    return 'sev-critical';
  }
  if (severity === 'warning') {
    return 'sev-warning';
  }
  return 'sev-other';
}

const STYLE = `
body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; background: #e8f4f8; color: #12303f; }
header { background: #0b4f6c; color: #fff; padding: 1rem 1.5rem; }
header h1 { margin: 0 0 .25rem 0; font-size: 1.4rem; }
header p { margin: 0; opacity: .85; font-size: .9rem; }
main { padding: 1rem 1.5rem; }
.counts { margin: 0 0 1rem 0; }
.counts span { display: inline-block; margin-right: 1.25rem; }
.wrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.15); }
th, td { text-align: left; padding: .5rem .7rem; border-bottom: 1px solid #d5e3ea; vertical-align: top; font-size: .9rem; }
th { background: #cfe6ef; }
td.time { white-space: nowrap; }
td.desc { white-space: pre-wrap; overflow-wrap: anywhere; }
.badge { display: inline-block; padding: .1rem .5rem; border-radius: .7rem; font-size: .8rem; font-weight: 600; white-space: nowrap; }
.firing { background: #f8d2d2; color: #8a1111; }
.resolved { background: #d3f0d6; color: #14601e; }
.unknown { background: #e3e3e3; color: #444; }
.sev-critical { background: #8a1111; color: #fff; }
.sev-warning { background: #f6dc9a; color: #6b4a00; }
.sev-other { background: #e3e3e3; color: #444; }
.empty { background: #fff; padding: 1.5rem; border-radius: .3rem; }
footer { padding: 0 1.5rem 1.5rem; font-size: .8rem; color: #456; }
`;

function renderRow(alert) {
  const since = alert.status === 'resolved' ? alert.endsAt : alert.startsAt;
  const sinceLabel = alert.status === 'resolved' ? 'behoben' : 'seit';
  const sinceText = since ? `<br><small>${sinceLabel} ${escapeHtml(formatTime(since))}</small>` : '';
  const severity = alert.severity
    ? `<span class="badge ${severityClass(alert.severity)}">${escapeHtml(alert.severity)}</span>`
    : '';
  return [
    '<tr>',
    `<td class="time">${escapeHtml(formatTime(alert.receivedAt))}${sinceText}</td>`,
    `<td><span class="badge ${statusClass(alert.status)}">${escapeHtml(statusLabel(alert.status))}</span></td>`,
    `<td>${escapeHtml(alert.alertname)}</td>`,
    `<td>${severity}</td>`,
    `<td>${escapeHtml(alert.summary)}</td>`,
    `<td class="desc">${escapeHtml(alert.description)}</td>`,
    '</tr>'
  ].join('');
}

// info: { firing, total, limit, version, pod, now }
function renderPage(alerts, info) {
  const rows = alerts.map(renderRow).join('\n');
  const body = alerts.length === 0
    ? '<p class="empty">Bisher sind keine Alerts eingegangen. In Bikini Bottom ist alles ruhig.</p>'
    : `<div class="wrap"><table>
<thead><tr><th>Zeit</th><th>Status</th><th>Alertname</th><th>Severity</th><th>Summary</th><th>Description</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>`;
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="10">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Alert-Posteingang | Bikini Bottom News</title>
<style>${STYLE}</style>
</head>
<body>
<header>
<h1>Alert-Posteingang der Bikini Bottom News</h1>
<p>Meldungen des Alertmanagers, neueste zuerst. Die Seite lädt sich alle 10 Sekunden neu.</p>
</header>
<main>
<p class="counts">
<span>Aktuell aktiv: <strong>${escapeHtml(info.firing)}</strong></span>
<span>Angezeigt: <strong>${escapeHtml(alerts.length)}</strong> von höchstens ${escapeHtml(info.limit)}</span>
<span>Seit Start empfangen: <strong>${escapeHtml(info.total)}</strong></span>
</p>
${body}
</main>
<footer>Stand ${escapeHtml(formatTime(info.now))}, Version ${escapeHtml(info.version)}, Pod ${escapeHtml(info.pod)}. Die Liste liegt nur im Arbeitsspeicher und beginnt nach einem Neustart leer.</footer>
</body>
</html>
`;
}

module.exports = { escapeHtml, formatTime, renderPage };
