/* Bikini Bottom News, Logik der Weboberfläche.
   Reines JavaScript ohne Framework. Die Seite spricht ausschließlich mit /api
   auf demselben Host, das Routing dorthin übernimmt der Ingress. */
(function () {
  'use strict';

  // ---------- Einstellungen ----------

  const PRUEF_INTERVALL_MS = 15000;
  const PRUEF_ZEITLIMIT_MS = 5000;
  const DATEN_ZEITLIMIT_MS = 20000;
  const LANGES_ZEITLIMIT_MS = 300000;
  const MAX_UPLOAD_BYTES = 8388608;
  const SEITENGROESSE = 13;
  const STANDARD_RESSORTS = ['Lokales', 'Wirtschaft', 'Sport', 'Kultur', 'Wissenschaft', 'Verkehr'];

  const TEXT_BACKEND_AUS = 'Die Redaktion ist gerade nicht erreichbar (Backend-Ausfall). Bitte versuchen Sie es in Kürze erneut.';
  const TEXT_DB_AUS = 'Das Archiv ist gerade nicht erreichbar (Datenbank-Ausfall). Artikel und Suche stehen vorübergehend nicht zur Verfügung.';
  const TEXT_DB_AUS_SCHREIBEN = 'Das Archiv ist gerade nicht erreichbar (Datenbank-Ausfall). Ihre Eingabe konnte nicht gespeichert werden. Bitte versuchen Sie es in Kürze erneut.';

  // ---------- Kleine Helfer ----------

  const $ = (auswahl) => document.querySelector(auswahl);

  // Baut ein Element ohne innerHTML. So kann kein Text aus der API als HTML landen.
  function el(tag, eigenschaften, ...kinder) {
    const knoten = document.createElement(tag);
    for (const [name, wert] of Object.entries(eigenschaften || {})) {
      if (wert === null || wert === undefined || wert === false) continue;
      if (name === 'class') knoten.className = wert;
      else if (name.startsWith('on')) knoten.addEventListener(name.slice(2), wert);
      else knoten.setAttribute(name, wert === true ? '' : String(wert));
    }
    for (const kind of kinder.flat()) {
      if (kind === null || kind === undefined || kind === false) continue;
      knoten.append(kind instanceof Node ? kind : document.createTextNode(String(kind)));
    }
    return knoten;
  }

  function leeren(knoten) {
    knoten.replaceChildren();
    return knoten;
  }

  const datumLang = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const datumZeit = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const nurZeit = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const zahlFormat = new Intl.NumberFormat('de-DE');

  function alsDatum(wert) {
    const d = new Date(wert);
    return wert && !Number.isNaN(d.getTime()) ? datumZeit.format(d) + ' Uhr' : '';
  }

  function alsSekunden(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n)) return 'unbekannt';
    return (n / 1000).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' s';
  }

  function alsGroesse(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n)) return 'unbekannt';
    if (n < 1024) return zahlFormat.format(n) + ' Byte';
    if (n < 1048576) return (n / 1024).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' kB';
    return (n / 1048576).toLocaleString('de-DE', { maximumFractionDigits: 2 }) + ' MB';
  }

  // Die API darf eine Liste direkt oder in einem Objekt liefern
  function alsListe(daten, ...schluessel) {
    if (Array.isArray(daten)) return daten;
    if (daten && typeof daten === 'object') {
      for (const s of schluessel) {
        if (Array.isArray(daten[s])) return daten[s];
      }
    }
    return [];
  }

  function ersterWert(objekt, ...schluessel) {
    for (const s of schluessel) {
      if (objekt && objekt[s] !== undefined && objekt[s] !== null) return objekt[s];
    }
    return undefined;
  }

  // ---------- Zugriff auf die API ----------

  // art: 'backend' (API nicht erreichbar), 'datenbank' (API antwortet, DB fehlt), 'http' (sonstiger Fehler)
  class ApiFehler extends Error {
    constructor(art, status, nachricht, daten) {
      super(nachricht);
      this.art = art;
      this.status = status;
      this.daten = daten || null;
    }
  }

  function jsonOderNull(text) {
    try {
      const daten = JSON.parse(text);
      return daten !== null && typeof daten === 'object' ? daten : null;
    } catch (fehler) {
      return null;
    }
  }

  function einzelheiten(daten) {
    const roh = ersterWert(daten, 'details', 'errors', 'fehler');
    if (Array.isArray(roh)) return roh.map((e) => (typeof e === 'string' ? e : ersterWert(e, 'message', 'msg') || JSON.stringify(e)));
    if (roh && typeof roh === 'object') return Object.entries(roh).map(([feld, text]) => feld + ': ' + text);
    return [];
  }

  // Übersetzt eine Fehlerantwort in eine verständliche deutsche Meldung
  function fehlerAusAntwort(status, daten, wartezeit, schreibend) {
    const code = daten && typeof daten.error === 'string' ? daten.error : '';
    if (code === 'database_unavailable' || (status === 503 && daten && daten.database === 'down')) {
      return new ApiFehler('datenbank', status, schreibend ? TEXT_DB_AUS_SCHREIBEN : TEXT_DB_AUS, daten);
    }
    if (status === 502 || status === 503 || status === 504 || code === 'backend_unavailable') {
      return new ApiFehler('backend', status, TEXT_BACKEND_AUS, daten);
    }
    const vomServer = daten && typeof daten.message === 'string' ? daten.message : '';
    let nachricht;
    if (status === 400 || status === 422) nachricht = vomServer || 'Die Eingabe ist unvollständig oder ungültig.';
    else if (status === 401) nachricht = 'Der API-Schlüssel fehlt oder ist falsch.';
    else if (status === 403) nachricht = 'Die Anfrage wurde vom Schutzfilter (Web Application Firewall) abgelehnt. Bitte prüfen Sie Ihre Eingabe auf ungewöhnliche Zeichenfolgen.';
    else if (status === 404) nachricht = vomServer || 'Der gesuchte Inhalt wurde nicht gefunden.';
    else if (status === 413) nachricht = 'Die Daten sind zu groß. Erlaubt sind höchstens 8 MB.';
    else if (status === 429) nachricht = 'Im Moment gehen sehr viele Einsendungen ein. Bitte versuchen Sie es ' + (wartezeit ? 'in ' + wartezeit + ' Sekunden' : 'gleich') + ' noch einmal.';
    else nachricht = 'Bei der Verarbeitung ist ein Fehler aufgetreten (HTTP ' + status + '). Bitte versuchen Sie es später erneut.';
    return new ApiFehler('http', status, nachricht, daten);
  }

  // Jeder Ausfall bei einem Datenaufruf stößt sofort eine Prüfung von /api/health an,
  // damit das Banner nicht erst nach 15 Sekunden erscheint
  function ausfallMelden(fehler) {
    if (fehler instanceof ApiFehler && fehler.art !== 'http') window.setTimeout(pruefeZustand, 0);
    return fehler;
  }

  async function api(pfad, optionen) {
    const { method = 'GET', json, headers = {}, zeitlimit = DATEN_ZEITLIMIT_MS } = optionen || {};
    const schreibend = method !== 'GET';
    const abbruch = new AbortController();
    const wecker = window.setTimeout(() => abbruch.abort(), zeitlimit);
    const kopf = Object.assign({ Accept: 'application/json' }, headers);
    let body;
    if (json !== undefined) {
      kopf['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    }
    let antwort;
    let text;
    try {
      antwort = await fetch(pfad, { method, headers: kopf, body, cache: 'no-store', credentials: 'same-origin', signal: abbruch.signal });
      text = await antwort.text();
    } catch (fehler) {
      // Verbindung abgelehnt, abgebrochen oder Zeitlimit: die API ist nicht erreichbar
      throw ausfallMelden(new ApiFehler('backend', 0, TEXT_BACKEND_AUS));
    } finally {
      window.clearTimeout(wecker);
    }
    const daten = jsonOderNull(text);
    if (antwort.ok && daten !== null) {
      // Gelingt ein Aufruf, während noch ein Banner steht, wird der Zustand sofort neu geprüft
      if (zustand !== null && zustand !== 'ok') window.setTimeout(pruefeZustand, 0);
      return daten;
    }
    if (antwort.ok) {
      // Erfolgsstatus ohne JSON kommt nicht von unserer API
      throw ausfallMelden(new ApiFehler('backend', antwort.status, TEXT_BACKEND_AUS));
    }
    throw ausfallMelden(fehlerAusAntwort(antwort.status, daten, antwort.headers.get('Retry-After'), schreibend));
  }

  // ---------- Meldungen ----------

  function meldung(art, text, zusatz) {
    return el('div', { class: 'meldung meldung--' + art, role: art === 'fehler' || art === 'warnung' ? 'alert' : 'status' }, el('p', null, text), zusatz);
  }

  function fehlerMeldung(fehler, erneut) {
    const istApi = fehler instanceof ApiFehler;
    // Bei einem Datenbank-Ausfall sind die API-Pods nicht bereit. Datenaufrufe
    // enden dann an der WAF mit 503 und sehen wie ein Backend-Ausfall aus. Die
    // Health-Prüfung kennt die wahre Ursache, deshalb hat ihr Ergebnis Vorrang.
    const dbAusfall = istApi && (fehler.art === 'datenbank' || (fehler.art === 'backend' && zustand === 'datenbank'));
    const art = dbAusfall ? 'warnung' : 'fehler';
    let text = istApi ? fehler.message : 'Es ist ein unerwarteter Fehler aufgetreten. Bitte laden Sie die Seite neu.';
    if (dbAusfall && fehler.art === 'backend') text = TEXT_DB_AUS;
    const punkte = istApi ? einzelheiten(fehler.daten) : [];
    return meldung(art, text, [
      punkte.length ? el('ul', null, punkte.map((p) => el('li', null, p))) : null,
      erneut ? el('button', { type: 'button', class: 'knopf knopf--klein', onclick: erneut }, 'Erneut versuchen') : null
    ]);
  }

  function ladeHinweis(text) {
    return el('p', { class: 'laden', role: 'status' }, text || 'Wird geladen');
  }

  // ---------- Systemstatus und Ausfall-Banner ----------

  // zustand: null (noch nie geprüft), 'ok', 'backend', 'datenbank'
  let zustand = null;
  let pruefungLaeuft = false;

  // Bewertet die Antwort von /api/health.
  // Gültiges JSON mit Feld database entscheidet, alles andere gilt als Backend-Ausfall.
  function bewerteHealth(status, daten) {
    if (daten && typeof daten.database === 'string') {
      if (daten.database !== 'up') return 'datenbank';
      return status >= 200 && status < 300 ? 'ok' : 'backend';
    }
    return 'backend';
  }

  async function pruefeZustand() {
    if (pruefungLaeuft) return;
    pruefungLaeuft = true;
    let neu = 'backend';
    let daten = null;
    const abbruch = new AbortController();
    const wecker = window.setTimeout(() => abbruch.abort(), PRUEF_ZEITLIMIT_MS);
    try {
      const antwort = await fetch('/api/health', { headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin', signal: abbruch.signal });
      daten = jsonOderNull(await antwort.text());
      neu = bewerteHealth(antwort.status, daten);
    } catch (fehler) {
      neu = 'backend';
    } finally {
      window.clearTimeout(wecker);
      pruefungLaeuft = false;
    }
    zeigeZustand(neu, daten);
  }

  function setzeLampe(knoten, farbe, text) {
    knoten.className = 'lampe lampe--' + farbe;
    knoten.textContent = text;
  }

  function zeigeZustand(neu, daten) {
    const banner = $('#banner');
    if (neu === 'ok') {
      banner.hidden = true;
      banner.classList.remove('banner--backend', 'banner--datenbank');
    } else {
      $('#banner-text').textContent = neu === 'datenbank' ? TEXT_DB_AUS : TEXT_BACKEND_AUS;
      banner.classList.toggle('banner--backend', neu === 'backend');
      banner.classList.toggle('banner--datenbank', neu === 'datenbank');
      banner.hidden = false;
    }

    if (neu === 'backend') {
      setzeLampe($('#status-backend'), 'rot', 'nicht erreichbar');
      setzeLampe($('#status-db'), 'grau', 'unbekannt');
      $('#status-version').textContent = 'unbekannt';
      $('#status-pod').textContent = 'unbekannt';
    } else {
      setzeLampe($('#status-backend'), 'gruen', 'erreichbar');
      if (neu === 'ok') setzeLampe($('#status-db'), 'gruen', 'erreichbar');
      else setzeLampe($('#status-db'), 'orange', 'nicht erreichbar');
      $('#status-version').textContent = daten && daten.version ? String(daten.version) : 'unbekannt';
      $('#status-pod').textContent = daten && daten.pod ? String(daten.pod) : 'unbekannt';
    }
    $('#status-zeit').textContent = nurZeit.format(new Date()) + ' Uhr';

    const vorher = zustand;
    zustand = neu;
    // Nach dem Ende eines Ausfalls lädt die aktuelle Ansicht ihre Daten von selbst neu
    if (neu === 'ok' && vorher !== null && vorher !== 'ok') zeigeRoute();
    // Wird ein Datenbank-Ausfall erkannt, zeigt die Ansicht die passende Meldung
    else if (neu === 'datenbank' && vorher !== 'datenbank') zeigeRoute();
  }

  async function ladeFrontendVersion() {
    try {
      const antwort = await fetch('version.json', { cache: 'no-store' });
      const daten = antwort.ok ? jsonOderNull(await antwort.text()) : null;
      if (daten && daten.version) $('#status-frontend').textContent = 'Version ' + daten.version;
    } catch (fehler) {
      // Die Angabe ist nur informativ
    }
  }

  // ---------- Navigation über den Teil hinter der Raute ----------

  let navMarke = 0;

  function sicherDekodieren(text) {
    try {
      return decodeURIComponent(text);
    } catch (fehler) {
      return text;
    }
  }

  function leseRoute() {
    const raute = window.location.hash;
    if (!raute.startsWith('#/')) return { name: 'liste', ressort: null };
    const [pfad, abfrage = ''] = raute.slice(2).split('?');
    const teile = pfad.split('/').filter(Boolean).map(sicherDekodieren);
    const parameter = new URLSearchParams(abfrage);
    if (teile.length === 0) return { name: 'liste', ressort: null };
    if (teile[0] === 'ressort' && teile[1]) return { name: 'liste', ressort: teile[1] };
    if (teile[0] === 'artikel' && /^\d+$/.test(teile[1] || '')) return { name: 'artikel', id: teile[1] };
    if (teile[0] === 'suche') return { name: 'suche', q: (parameter.get('q') || '').trim() };
    if (['leserbriefe', 'leserfoto', 'redaktion'].includes(teile[0])) return { name: teile[0] };
    return { name: 'unbekannt' };
  }

  function zeigeRoute() {
    const route = leseRoute();
    const marke = ++navMarke;
    for (const ansicht of document.querySelectorAll('.ansicht')) {
      ansicht.hidden = ansicht.id !== 'ansicht-' + route.name;
    }
    for (const verweis of document.querySelectorAll('[data-nav]')) {
      const aktiv = verweis.dataset.nav === route.name || (route.name === 'artikel' && verweis.dataset.nav === 'liste');
      if (aktiv) verweis.setAttribute('aria-current', 'page');
      else verweis.removeAttribute('aria-current');
    }
    document.title = 'Bikini Bottom News';
    if (route.name === 'liste') zeigeListe(route.ressort, marke);
    else if (route.name === 'artikel') zeigeArtikel(route.id, marke);
    else if (route.name === 'suche') zeigeSuche(route.q, marke);
    else if (route.name === 'leserbriefe') ladeLeserbriefe(marke);
    else if (route.name === 'redaktion') fuelleRessortAuswahl();
  }

  // ---------- Ressorts ----------

  let ressortListe = null;

  function ressortName(eintrag) {
    return typeof eintrag === 'string' ? eintrag : String(ersterWert(eintrag, 'ressort', 'name') || '');
  }

  function ressortAnzahl(eintrag) {
    const n = Number(ersterWert(eintrag, 'count', 'anzahl', 'articles', 'article_count', 'total'));
    return Number.isFinite(n) ? n : null;
  }

  async function ladeRessorts() {
    try {
      const daten = await api('/api/ressorts');
      ressortListe = alsListe(daten, 'ressorts', 'items').map((e) => ({ name: ressortName(e), anzahl: ressortAnzahl(e) })).filter((e) => e.name);
    } catch (fehler) {
      // Ohne Antwort bleiben die bekannten Ressorts ohne Anzahl stehen
      ressortListe = null;
    }
    return ressortListe;
  }

  function zeichneRessorts(aktiv) {
    const liste = ressortListe && ressortListe.length ? ressortListe : STANDARD_RESSORTS.map((name) => ({ name, anzahl: null }));
    const marken = [el('a', { class: 'ressort-marke', href: '#/', 'aria-current': aktiv ? null : 'true' }, 'Alle')];
    for (const r of liste) {
      marken.push(el('a', {
        class: 'ressort-marke',
        href: '#/ressort/' + encodeURIComponent(r.name),
        'aria-current': aktiv === r.name ? 'true' : null
      }, r.name, r.anzahl === null ? null : el('span', { class: 'ressort-marke__zahl' }, r.anzahl)));
    }
    leeren($('#ressorts')).append(...marken);
  }

  function fuelleRessortAuswahl() {
    const auswahl = $('#ar-ressort');
    const bisher = auswahl.value;
    const namen = new Set(STANDARD_RESSORTS);
    for (const r of ressortListe || []) namen.add(r.name);
    leeren(auswahl).append(...Array.from(namen, (name) => el('option', { value: name }, name)));
    if (bisher && namen.has(bisher)) auswahl.value = bisher;
  }

  // ---------- Artikelliste ----------

  const liste = { ressort: null, geladen: 0, gesamt: 0 };

  function artikelKarte(artikel, aufmacher) {
    const ziel = '#/artikel/' + encodeURIComponent(artikel.id);
    const meta = [artikel.author ? 'Von ' + artikel.author : '', alsDatum(artikel.published_at)].filter(Boolean).join(' · ');
    return el('article', { class: aufmacher ? 'karte karte--aufmacher' : 'karte' },
      artikel.ressort ? el('a', { class: 'karte__ressort', href: '#/ressort/' + encodeURIComponent(artikel.ressort) }, artikel.ressort) : null,
      el(aufmacher ? 'h2' : 'h3', { class: 'karte__titel' }, el('a', { href: ziel }, artikel.title || 'Ohne Überschrift')),
      artikel.teaser ? el('p', { class: 'karte__teaser' }, artikel.teaser) : null,
      el('p', { class: 'karte__meta' }, meta));
  }

  async function ladeArtikelSeite(marke, erste) {
    const ziel = $('#artikel-liste');
    const knopf = $('#mehr-laden');
    const meldungen = leeren($('#liste-meldung'));
    knopf.disabled = true;
    if (erste) {
      liste.geladen = 0;
      leeren(ziel).append(ladeHinweis('Die Meldungen werden aus dem Archiv geholt'));
      knopf.hidden = true;
    }
    const parameter = new URLSearchParams({ limit: String(SEITENGROESSE), offset: String(liste.geladen) });
    if (liste.ressort) parameter.set('ressort', liste.ressort);
    try {
      const daten = await api('/api/articles?' + parameter.toString());
      if (marke !== navMarke) return;
      const artikel = alsListe(daten, 'articles', 'items');
      const gesamt = Number(ersterWert(daten, 'total'));
      if (erste) leeren(ziel);
      artikel.forEach((a, i) => ziel.append(artikelKarte(a, erste && i === 0)));
      liste.geladen += artikel.length;
      liste.gesamt = Number.isFinite(gesamt) ? gesamt : liste.geladen;
      if (liste.geladen === 0) {
        meldungen.append(meldung('info', liste.ressort ? 'In diesem Ressort gibt es noch keine Meldungen.' : 'Im Archiv liegen noch keine Meldungen.'));
      }
      $('#liste-info').textContent = liste.geladen ? liste.geladen + ' von ' + liste.gesamt + ' Meldungen' : '';
      knopf.hidden = artikel.length === 0 || liste.geladen >= liste.gesamt;
    } catch (fehler) {
      if (marke !== navMarke) return;
      if (erste) leeren(ziel);
      $('#liste-info').textContent = '';
      meldungen.append(fehlerMeldung(fehler, () => ladeArtikelSeite(navMarke, erste)));
    } finally {
      knopf.disabled = false;
    }
  }

  function zeigeListe(ressort, marke) {
    liste.ressort = ressort;
    $('#liste-titel').textContent = ressort ? 'Ressort ' + ressort : 'Aktuelle Meldungen';
    if (ressort) document.title = ressort + ' | Bikini Bottom News';
    zeichneRessorts(ressort);
    ladeRessorts().then(() => {
      if (marke === navMarke) zeichneRessorts(ressort);
    });
    ladeArtikelSeite(marke, true);
  }

  // ---------- Einzelner Artikel ----------

  async function zeigeArtikel(id, marke) {
    const ziel = leeren($('#artikel'));
    const meldungen = leeren($('#artikel-meldung'));
    ziel.append(ladeHinweis('Der Artikel wird geholt'));
    try {
      const daten = await api('/api/articles/' + encodeURIComponent(id));
      if (marke !== navMarke) return;
      const a = daten.article && typeof daten.article === 'object' ? daten.article : daten;
      const absaetze = String(a.body || '').split(/\n\s*\n|\r\n\s*\r\n/).map((t) => t.trim()).filter(Boolean);
      // Lesezeit bei rund 200 Wörtern pro Minute, mindestens eine Minute
      const woerter = absaetze.join(' ').split(/\s+/).filter(Boolean).length;
      const lesezeit = woerter ? 'Lesezeit ' + Math.max(1, Math.round(woerter / 200)) + ' Min.' : '';
      const meta = [a.author ? 'Von ' + a.author : '', alsDatum(a.published_at), lesezeit].filter(Boolean).join(' · ');
      document.title = (a.title || 'Artikel') + ' | Bikini Bottom News';
      // Der Umweg über el() überspringt fehlende Teile, append() würde aus null den Text "null" machen
      leeren(ziel).append(...el('div', null,
        a.ressort ? el('a', { class: 'artikel__ressort', href: '#/ressort/' + encodeURIComponent(a.ressort) }, a.ressort) : null,
        el('h1', { class: 'artikel__titel' }, a.title || 'Ohne Überschrift'),
        a.teaser ? el('p', { class: 'artikel__teaser' }, a.teaser) : null,
        el('p', { class: 'artikel__meta' }, meta),
        el('div', { class: 'artikel__text' }, absaetze.map((t) => el('p', null, t)))).childNodes);
    } catch (fehler) {
      if (marke !== navMarke) return;
      leeren(ziel);
      if (fehler instanceof ApiFehler && fehler.status === 404) {
        meldungen.append(meldung('info', 'Diesen Artikel gibt es nicht oder nicht mehr.'));
      } else {
        meldungen.append(fehlerMeldung(fehler, () => zeigeArtikel(id, navMarke)));
      }
    }
  }

  // ---------- Suche ----------

  // ts_headline markiert Treffer mit <b>. Der Text wird nie als HTML eingesetzt,
  // sondern an den Marken zerlegt und als Textknoten mit <mark> aufgebaut.
  function ausschnitt(text) {
    return String(text || '').split(/<\/?b>/i).map((teil, i) => (i % 2 === 1 ? el('mark', null, teil) : teil));
  }

  async function zeigeSuche(q, marke) {
    const ergebnisse = leeren($('#suche-ergebnisse'));
    const meldungen = leeren($('#suche-meldung'));
    const info = $('#suche-info');
    $('#suche-feld').value = q;
    $('#kopf-suche-feld').value = q;
    if (!q) {
      info.textContent = 'Geben Sie einen Suchbegriff ein. Mehrere Wörter grenzen die Suche ein.';
      return;
    }
    document.title = 'Suche nach ' + q + ' | Bikini Bottom News';
    info.textContent = '';
    ergebnisse.append(el('li', null, ladeHinweis('Das Archiv wird durchsucht')));
    try {
      const daten = await api('/api/search?' + new URLSearchParams({ q, limit: '20' }).toString());
      if (marke !== navMarke) return;
      const treffer = alsListe(daten, 'results', 'articles', 'items', 'treffer');
      leeren(ergebnisse);
      info.textContent = treffer.length === 0 ? '' : treffer.length === 1 ? 'Ein Treffer' : treffer.length + ' Treffer';
      if (treffer.length === 0) {
        meldungen.append(meldung('info', 'Zu diesem Suchbegriff wurde im Archiv nichts gefunden.'));
      }
      for (const t of treffer) {
        const meta = [t.ressort, t.author ? 'Von ' + t.author : '', alsDatum(t.published_at)].filter(Boolean).join(' · ');
        ergebnisse.append(el('li', { class: 'treffer' },
          el('h2', null, el('a', { href: '#/artikel/' + encodeURIComponent(t.id) }, t.title || 'Ohne Überschrift')),
          el('p', null, ausschnitt(t.snippet || t.teaser)),
          el('p', { class: 'karte__meta' }, meta)));
      }
    } catch (fehler) {
      if (marke !== navMarke) return;
      leeren(ergebnisse);
      meldungen.append(fehlerMeldung(fehler, () => zeigeSuche(q, navMarke)));
    }
  }

  function sucheStarten(ereignis, feld) {
    ereignis.preventDefault();
    const q = feld.value.trim();
    const ziel = q ? '#/suche?q=' + encodeURIComponent(q) : '#/suche';
    if (window.location.hash === ziel) zeigeRoute();
    else window.location.hash = ziel;
  }

  // ---------- Formulare allgemein ----------

  function pruefeFormular(formular, meldungen) {
    if (formular.checkValidity()) return true;
    leeren(meldungen).append(meldung('fehler', 'Bitte füllen Sie alle Felder vollständig aus.'));
    formular.reportValidity();
    return false;
  }

  function wert(formular, name) {
    return String(formular.elements[name].value || '').trim();
  }

  // ---------- Leserbriefe ----------

  async function ladeLeserbriefe(marke) {
    const ziel = leeren($('#leserbriefe-liste'));
    const meldungen = leeren($('#leserbriefe-meldung'));
    ziel.append(el('li', null, ladeHinweis('Die Post wird sortiert')));
    try {
      const daten = await api('/api/leserbriefe?limit=10');
      if (marke !== navMarke) return;
      const briefe = alsListe(daten, 'leserbriefe', 'items', 'letters');
      leeren(ziel);
      if (briefe.length === 0) meldungen.append(meldung('info', 'Noch hat niemand geschrieben. Machen Sie den Anfang.'));
      for (const b of briefe) {
        ziel.append(el('li', { class: 'brief' },
          el('h3', null, b.betreff || 'Ohne Betreff'),
          el('p', null, b.text || ''),
          el('p', { class: 'brief__meta' }, [b.name, alsDatum(b.created_at)].filter(Boolean).join(' · '))));
      }
    } catch (fehler) {
      if (marke !== navMarke) return;
      leeren(ziel);
      meldungen.append(fehlerMeldung(fehler, () => ladeLeserbriefe(navMarke)));
    }
  }

  async function sendeLeserbrief(ereignis) {
    ereignis.preventDefault();
    const formular = ereignis.currentTarget;
    const meldungen = $('#leserbrief-meldung');
    if (!pruefeFormular(formular, meldungen)) return;
    const knopf = formular.querySelector('button[type="submit"]');
    knopf.disabled = true;
    leeren(meldungen).append(ladeHinweis('Der Brief wird zugestellt'));
    try {
      const antwort = await api('/api/leserbriefe', {
        method: 'POST',
        json: { name: wert(formular, 'name'), betreff: wert(formular, 'betreff'), text: wert(formular, 'text') }
      });
      leeren(meldungen).append(meldung('erfolg', 'Vielen Dank, Ihr Leserbrief ist eingegangen.',
        el('p', null, 'Eingangsnummer ' + ersterWert(antwort, 'id') + ', angenommen von Pod ', el('span', { class: 'kennung' }, antwort.pod || 'unbekannt'))));
      formular.reset();
      $('#lb-zaehler').textContent = '0';
      ladeLeserbriefe(navMarke);
    } catch (fehler) {
      leeren(meldungen).append(fehlerMeldung(fehler));
    } finally {
      knopf.disabled = false;
    }
  }

  // ---------- Leserfoto ----------

  // Der Dateiname geht als Parameter in die Adresse. Umlaute und Sonderzeichen
  // werden vereinfacht, damit die Web Application Firewall keinen Anstoß nimmt.
  function sichererDateiname(name) {
    const ersetzt = String(name || 'foto')
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
      .replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss')
      .normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(-100);
    return ersetzt || 'foto';
  }

  // XMLHttpRequest statt fetch, weil nur so der Fortschritt des Hochladens sichtbar wird.
  // Der Browser sendet die Datei als Datenstrom, sie wird nicht in den Speicher der Seite geladen.
  function ladeDateiHoch(datei, beiFortschritt) {
    return new Promise((erfuellt, abgelehnt) => {
      const anfrage = new XMLHttpRequest();
      anfrage.open('POST', '/api/media?name=' + encodeURIComponent(sichererDateiname(datei.name)));
      anfrage.setRequestHeader('Content-Type', datei.type || 'application/octet-stream');
      anfrage.setRequestHeader('Accept', 'application/json');
      anfrage.timeout = LANGES_ZEITLIMIT_MS;
      anfrage.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) beiFortschritt(Math.round((e.loaded / e.total) * 100));
      });
      anfrage.addEventListener('load', () => {
        const daten = jsonOderNull(anfrage.responseText);
        const ok = anfrage.status >= 200 && anfrage.status < 300;
        if (ok && daten) erfuellt(daten);
        else if (ok) abgelehnt(ausfallMelden(new ApiFehler('backend', anfrage.status, TEXT_BACKEND_AUS)));
        else abgelehnt(ausfallMelden(fehlerAusAntwort(anfrage.status, daten, anfrage.getResponseHeader('Retry-After'), true)));
      });
      const ausfall = () => abgelehnt(ausfallMelden(new ApiFehler('backend', 0, TEXT_BACKEND_AUS)));
      anfrage.addEventListener('error', ausfall);
      anfrage.addEventListener('timeout', ausfall);
      anfrage.addEventListener('abort', ausfall);
      anfrage.send(datei);
    });
  }

  function zeigeDateiauswahl() {
    const datei = $('#foto-datei').files[0];
    const info = $('#foto-auswahl');
    leeren($('#foto-meldung'));
    if (!datei) {
      info.textContent = 'Noch keine Datei gewählt.';
      return;
    }
    info.textContent = datei.name + ', ' + alsGroesse(datei.size);
    if (datei.size > MAX_UPLOAD_BYTES) {
      $('#foto-meldung').append(meldung('fehler', 'Diese Datei ist zu groß (' + alsGroesse(datei.size) + '). Erlaubt sind höchstens 8 MB.'));
    }
  }

  async function sendeFoto(ereignis) {
    ereignis.preventDefault();
    const meldungen = $('#foto-meldung');
    const datei = $('#foto-datei').files[0];
    if (!datei) {
      leeren(meldungen).append(meldung('fehler', 'Bitte wählen Sie zuerst eine Datei aus.'));
      return;
    }
    if (datei.size === 0) {
      leeren(meldungen).append(meldung('fehler', 'Die gewählte Datei ist leer.'));
      return;
    }
    if (datei.size > MAX_UPLOAD_BYTES) {
      leeren(meldungen).append(meldung('fehler', 'Diese Datei ist zu groß (' + alsGroesse(datei.size) + '). Erlaubt sind höchstens 8 MB.'));
      return;
    }
    const knopf = $('#foto-senden');
    const balken = $('#foto-balken');
    const prozent = $('#foto-prozent');
    knopf.disabled = true;
    leeren(meldungen);
    balken.value = 0;
    prozent.textContent = '0 %';
    $('#foto-fortschritt').hidden = false;
    const beginn = performance.now();
    try {
      const antwort = await ladeDateiHoch(datei, (p) => {
        balken.value = p;
        prozent.textContent = p + ' %';
      });
      const gesamt = performance.now() - beginn;
      meldungen.append(meldung('erfolg', 'Vielen Dank, Ihr Foto ist in der Bildredaktion angekommen.',
        el('dl', { class: 'kennzahlen' },
          el('dt', null, 'Nummer'), el('dd', null, ersterWert(antwort, 'id')),
          el('dt', null, 'Datei'), el('dd', null, antwort.name || datei.name),
          el('dt', null, 'Größe'), el('dd', null, alsGroesse(ersterWert(antwort, 'size', 'size_bytes'))),
          el('dt', null, 'Prüfsumme'), el('dd', { class: 'kennung' }, antwort.sha256 || 'unbekannt'),
          el('dt', null, 'Verarbeitung'), el('dd', null, alsSekunden(antwort.durationMs) + ' im Pod, ' + alsSekunden(gesamt) + ' insgesamt'),
          el('dt', null, 'Pod'), el('dd', { class: 'kennung' }, antwort.pod || 'unbekannt'))));
      $('#foto-formular').reset();
      $('#foto-auswahl').textContent = 'Noch keine Datei gewählt.';
    } catch (fehler) {
      meldungen.append(fehlerMeldung(fehler));
    } finally {
      $('#foto-fortschritt').hidden = true;
      knopf.disabled = false;
    }
  }

  // ---------- Redaktion ----------

  // Der Schlüssel wird bei jedem Auftrag frisch aus dem Feld gelesen und nirgends abgelegt
  function leseSchluessel(meldungen) {
    const schluessel = $('#api-schluessel').value.trim();
    if (!schluessel) {
      leeren(meldungen).append(meldung('fehler', 'Bitte geben Sie oben zuerst den API-Schlüssel ein.'));
      $('#api-schluessel').focus();
      return null;
    }
    return schluessel;
  }

  async function sendeArtikel(ereignis) {
    ereignis.preventDefault();
    const formular = ereignis.currentTarget;
    const meldungen = $('#artikel-formular-meldung');
    if (!pruefeFormular(formular, meldungen)) return;
    const schluessel = leseSchluessel(meldungen);
    if (!schluessel) return;
    const knopf = formular.querySelector('button[type="submit"]');
    knopf.disabled = true;
    leeren(meldungen).append(ladeHinweis('Der Artikel geht in den Druck'));
    try {
      const antwort = await api('/api/articles', {
        method: 'POST',
        headers: { 'X-API-Key': schluessel },
        json: {
          title: wert(formular, 'title'),
          teaser: wert(formular, 'teaser'),
          body: wert(formular, 'body'),
          ressort: wert(formular, 'ressort'),
          author: wert(formular, 'author')
        }
      });
      const artikel = antwort.article && typeof antwort.article === 'object' ? antwort.article : antwort;
      leeren(meldungen).append(meldung('erfolg', 'Der Artikel ist veröffentlicht.',
        artikel.id !== undefined ? el('p', null, el('a', { href: '#/artikel/' + encodeURIComponent(artikel.id) }, 'Zum Artikel')) : null));
      formular.reset();
      ressortListe = null;
    } catch (fehler) {
      leeren(meldungen).append(fehlerMeldung(fehler));
    } finally {
      knopf.disabled = false;
    }
  }

  function berichtTabelle(zeilen) {
    return el('div', { class: 'tabelle-rahmen' }, el('table', null,
      el('caption', null, 'Aufträge'),
      el('thead', null, el('tr', null,
        el('th', { scope: 'col' }, 'Nr.'),
        el('th', { scope: 'col' }, 'Ergebnis'),
        el('th', { scope: 'col' }, 'Pod'),
        el('th', { scope: 'col', class: 'zahl' }, 'Gewartet'),
        el('th', { scope: 'col', class: 'zahl' }, 'Erzeugt in'),
        el('th', { scope: 'col', class: 'zahl' }, 'Laufzeit'))),
      el('tbody', null, zeilen.map((z, i) => el('tr', null,
        el('td', null, i + 1),
        el('td', null, z.fehler ? (z.fehler instanceof ApiFehler && z.fehler.status ? 'Fehler (HTTP ' + z.fehler.status + ')' : 'Fehler') : 'fertig'),
        el('td', { class: 'kennung' }, z.daten ? z.daten.pod || 'unbekannt' : ''),
        el('td', { class: 'zahl' }, z.daten ? alsSekunden(z.daten.waitedMs) : ''),
        el('td', { class: 'zahl' }, z.daten ? alsSekunden(z.daten.renderMs) : ''),
        el('td', { class: 'zahl' }, alsSekunden(z.dauer)))))));
  }

  function berichtInhalt(daten) {
    const ressorts = alsListe(daten.ressorts).map((r) => ({ name: ressortName(r), anzahl: ressortAnzahl(r) || 0 }));
    const hoechstwert = Math.max(1, ...ressorts.map((r) => r.anzahl));
    return el('div', { class: 'tabelle-rahmen' },
      el('dl', { class: 'kennzahlen' },
        el('dt', null, 'Bericht'), el('dd', { class: 'kennung' }, daten.reportId || 'unbekannt'),
        el('dt', null, 'Erstellt'), el('dd', null, alsDatum(daten.generatedAt) || 'unbekannt')),
      el('table', null,
        el('caption', null, 'Artikel je Ressort'),
        el('tbody', null, ressorts.map((r) => el('tr', null,
          el('th', { scope: 'row' }, r.name),
          el('td', null, el('meter', { min: 0, max: hoechstwert, value: r.anzahl, 'aria-label': r.name })),
          el('td', { class: 'zahl' }, r.anzahl))))));
  }

  async function erzeugeBericht(ereignis) {
    ereignis.preventDefault();
    const formular = ereignis.currentTarget;
    const meldungen = $('#bericht-meldung');
    const ergebnis = $('#bericht-ergebnis');
    if (!pruefeFormular(formular, meldungen)) return;
    const schluessel = leseSchluessel(meldungen);
    if (!schluessel) return;
    const anzahl = Math.min(10, Math.max(1, Number.parseInt(formular.elements.anzahl.value, 10) || 1));
    const knopf = $('#bericht-start');
    const uhr = $('#bericht-uhr');
    knopf.disabled = true;
    leeren(meldungen);
    leeren(ergebnis);
    const beginn = performance.now();
    const tick = () => {
      uhr.textContent = (anzahl === 1 ? 'Der Wochenrückblick wird erzeugt' : anzahl + ' Wochenrückblicke werden erzeugt') + ', Laufzeit bisher ' + alsSekunden(performance.now() - beginn);
    };
    tick();
    uhr.hidden = false;
    const takt = window.setInterval(tick, 100);

    const auftraege = Array.from({ length: anzahl }, async () => {
      const start = performance.now();
      try {
        const daten = await api('/api/reports/weekly', { method: 'POST', headers: { 'X-API-Key': schluessel }, zeitlimit: LANGES_ZEITLIMIT_MS });
        return { daten, dauer: performance.now() - start };
      } catch (fehler) {
        return { fehler, dauer: performance.now() - start };
      }
    });
    const zeilen = await Promise.all(auftraege);
    window.clearInterval(takt);
    uhr.hidden = true;
    knopf.disabled = false;

    const gesamt = performance.now() - beginn;
    const fertige = zeilen.filter((z) => z.daten);
    const ersterFehler = zeilen.find((z) => z.fehler);
    if (ersterFehler) meldungen.append(fehlerMeldung(ersterFehler.fehler));
    if (fertige.length) {
      const pods = new Set(fertige.map((z) => z.daten.pod || 'unbekannt'));
      const text = fertige.length === 1
        ? 'Der Wochenrückblick ist fertig. Laufzeit ' + alsSekunden(gesamt) + ', erzeugt von Pod ' + Array.from(pods)[0] + '.'
        : fertige.length + ' Wochenrückblicke sind fertig. Gesamtlaufzeit ' + alsSekunden(gesamt) + ', verteilt auf ' + pods.size + (pods.size === 1 ? ' Pod.' : ' Pods.');
      meldungen.append(meldung('erfolg', text));
      ergebnis.append(berichtTabelle(zeilen), berichtInhalt(fertige[0].daten));
    } else if (zeilen.length > 1) {
      ergebnis.append(berichtTabelle(zeilen));
    }
  }

  // ---------- Start ----------

  function start() {
    // Ausgabe 1 erschien am 1. Mai 1999, dem Tag der ersten Folge. Danach jeden Tag eine Ausgabe.
    const heute = new Date();
    const ausgabe = Math.floor((Date.UTC(heute.getFullYear(), heute.getMonth(), heute.getDate()) - Date.UTC(1999, 4, 1)) / 86400000) + 1;
    $('#kopf-datum').textContent = 'Ausgabe Nr. ' + ausgabe.toLocaleString('de-DE') + ' · ' + datumLang.format(heute);

    window.addEventListener('hashchange', () => {
      // Sprungmarken wie #inhalt sind keine Navigation
      if (window.location.hash && !window.location.hash.startsWith('#/')) return;
      zeigeRoute();
      window.scrollTo(0, 0);
    });

    $('#kopf-suche').addEventListener('submit', (e) => sucheStarten(e, $('#kopf-suche-feld')));
    $('#suche-formular').addEventListener('submit', (e) => sucheStarten(e, $('#suche-feld')));
    $('#mehr-laden').addEventListener('click', () => ladeArtikelSeite(navMarke, false));
    $('#leserbrief-formular').addEventListener('submit', sendeLeserbrief);
    $('#lb-text').addEventListener('input', (e) => {
      $('#lb-zaehler').textContent = String(e.target.value.length);
    });
    $('#foto-datei').addEventListener('change', zeigeDateiauswahl);
    $('#foto-formular').addEventListener('submit', sendeFoto);
    $('#artikel-formular').addEventListener('submit', sendeArtikel);
    $('#bericht-formular').addEventListener('submit', erzeugeBericht);

    fuelleRessortAuswahl();
    zeigeRoute();
    ladeFrontendVersion();

    // Systemstatus sofort, danach alle 15 Sekunden und beim Zurückkehren auf die Seite
    pruefeZustand();
    window.setInterval(pruefeZustand, PRUEF_INTERVALL_MS);
    window.addEventListener('online', pruefeZustand);
    window.addEventListener('offline', pruefeZustand);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') pruefeZustand();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
