'use strict';

const express = require('express');
const { HttpError } = require('../errors');
const { asyncHandler } = require('../middleware/errors');
const { ARTICLE_RULES, RESSORTS, validateBody, parseIntParam } = require('../validation');

const LIST_COLUMNS = 'id, title, teaser, ressort, author, published_at';
const MAX_SERIAL = 2147483647;

function articleRoutes({ db, requireKey, jsonBody }) {
  const router = express.Router();

  router.get('/api/ressorts', asyncHandler(async (req, res) => {
    const result = await db.query(
      'SELECT ressort, count(*)::int AS count FROM articles GROUP BY ressort ORDER BY ressort',
    );
    res.json({ ressorts: result.rows });
  }));

  router.get('/api/articles', asyncHandler(async (req, res) => {
    const limit = parseIntParam(req.query.limit, { name: 'limit', fallback: 20, min: 1, max: 100 });
    const offset = parseIntParam(req.query.offset, { name: 'offset', fallback: 0, min: 0, max: 1000000 });
    const ressort = typeof req.query.ressort === 'string' && req.query.ressort.trim() !== ''
      ? req.query.ressort.trim()
      : null;
    if (ressort && !RESSORTS.includes(ressort)) {
      throw new HttpError(400, 'invalid_parameter', `Unbekanntes Ressort. Erlaubt sind: ${RESSORTS.join(', ')}.`);
    }

    // Ein NULL-Parameter schaltet den Filter ab, so reicht eine Abfrage für beide Fälle.
    const [list, count] = await Promise.all([
      db.query(
        `SELECT ${LIST_COLUMNS} FROM articles
          WHERE ($1::text IS NULL OR ressort = $1)
          ORDER BY published_at DESC, id DESC
          LIMIT $2 OFFSET $3`,
        [ressort, limit, offset],
      ),
      db.query(
        'SELECT count(*)::int AS total FROM articles WHERE ($1::text IS NULL OR ressort = $1)',
        [ressort],
      ),
    ]);
    res.json({ articles: list.rows, total: count.rows[0].total, limit, offset });
  }));

  router.get('/api/articles/:id', asyncHandler(async (req, res) => {
    const id = /^\d{1,10}$/.test(req.params.id) ? Number(req.params.id) : NaN;
    if (!(id >= 1 && id <= MAX_SERIAL)) {
      throw new HttpError(404, 'not_found', 'Diesen Artikel gibt es nicht.');
    }
    const result = await db.query(`SELECT ${LIST_COLUMNS}, body FROM articles WHERE id = $1`, [id]);
    if (result.rows.length === 0) {
      throw new HttpError(404, 'not_found', 'Diesen Artikel gibt es nicht.');
    }
    res.json(result.rows[0]);
  }));

  router.post('/api/articles', requireKey, jsonBody, asyncHandler(async (req, res) => {
    const article = validateBody(req.body, ARTICLE_RULES);
    const result = await db.query(
      `INSERT INTO articles (title, teaser, body, ressort, author)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${LIST_COLUMNS}, body`,
      [article.title, article.teaser, article.body, article.ressort, article.author],
    );
    res.status(201).json(result.rows[0]);
  }));

  return router;
}

module.exports = { articleRoutes };
