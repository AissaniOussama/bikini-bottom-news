'use strict';

const express = require('express');
const { HttpError } = require('../errors');
const { asyncHandler } = require('../middleware/errors');
const { parseIntParam } = require('../validation');

// ts_headline markiert Treffer mit diesen Platzhaltern. Die API maskiert danach
// den gesamten Ausschnitt für HTML und ersetzt erst dann die Platzhalter durch
// <b>. So enthält `snippet` garantiert kein anderes Markup als <b>.
const MARK_START = '[[bbn-treffer]]';
const MARK_STOP = '[[/bbn-treffer]]';
const HEADLINE_OPTIONS = `StartSel="${MARK_START}", StopSel="${MARK_STOP}", MaxWords=30, MinWords=12, MaxFragments=2`;

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

function toSafeSnippet(headline) {
  return escapeHtml(headline ?? '')
    .replaceAll(MARK_START, '<b>')
    .replaceAll(MARK_STOP, '</b>');
}

function searchRoutes({ db }) {
  const router = express.Router();

  router.get('/api/search', asyncHandler(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q === '') {
      throw new HttpError(400, 'missing_query', 'Bitte einen Suchbegriff angeben (Parameter q).');
    }
    if (q.length > 200) {
      throw new HttpError(400, 'invalid_parameter', 'Der Suchbegriff darf höchstens 200 Zeichen lang sein.');
    }
    const limit = parseIntParam(req.query.limit, { name: 'limit', fallback: 20, min: 1, max: 50 });

    // Die Suche läuft über den GIN-Index auf search_vector. ts_headline wird
    // nur für die Treffer der begrenzten Ergebnisliste berechnet.
    const result = await db.query(
      `SELECT a.id, a.title, a.teaser, a.ressort, a.author, a.published_at,
              ts_rank(a.search_vector, query) AS rank,
              ts_headline('german', a.body, query, $3) AS snippet
         FROM articles a, websearch_to_tsquery('german', $1) AS query
        WHERE a.search_vector @@ query
        ORDER BY rank DESC, a.published_at DESC
        LIMIT $2`,
      [q, limit, HEADLINE_OPTIONS],
    );
    const results = result.rows.map((row) => ({ ...row, snippet: toSafeSnippet(row.snippet) }));
    res.json({ q, results, total: results.length });
  }));

  return router;
}

module.exports = { searchRoutes, toSafeSnippet, escapeHtml };
