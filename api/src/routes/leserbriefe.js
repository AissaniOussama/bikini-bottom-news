'use strict';

const express = require('express');
const { asyncHandler } = require('../middleware/errors');
const { LESERBRIEF_RULES, validateBody, parseIntParam } = require('../validation');

// In der Übersicht reicht der Anfang eines Briefs.
const PREVIEW_CHARS = 280;

function leserbriefRoutes({ config, db, jsonBody }) {
  const router = express.Router();

  router.get('/api/leserbriefe', asyncHandler(async (req, res) => {
    const limit = parseIntParam(req.query.limit, { name: 'limit', fallback: 10, min: 1, max: 50 });
    const result = await db.query(
      `SELECT id::int AS id, name, betreff,
              CASE WHEN char_length(text) > $2 THEN left(text, $2) || '…' ELSE text END AS text,
              created_at
         FROM leserbriefe
        ORDER BY created_at DESC, id DESC
        LIMIT $1`,
      [limit, PREVIEW_CHARS],
    );
    res.json({ leserbriefe: result.rows });
  }));

  router.post('/api/leserbriefe', jsonBody, asyncHandler(async (req, res) => {
    const brief = validateBody(req.body, LESERBRIEF_RULES);
    const result = await db.query(
      'INSERT INTO leserbriefe (name, betreff, text) VALUES ($1, $2, $3) RETURNING id',
      [brief.name, brief.betreff, brief.text],
    );
    res.status(201).json({ id: Number(result.rows[0].id), pod: config.pod });
  }));

  return router;
}

module.exports = { leserbriefRoutes };
