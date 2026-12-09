import { Router } from 'express';
import { findJobs, DEFAULT_SOURCES, SOURCE_ALIASES } from '../services/job-scraper.js';
import db from '../db.js';
import { createJobPosting } from '../services/job-posting-store.js';

const router = Router();

// Search for jobs on job boards.
router.get('/search', async (req, res, next) => {
  const { search, sources, limit } = req.query;

  const requested = sources
    ? String(sources).split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_SOURCES;

  try {
    const outcome = await findJobs(
      search ? String(search) : undefined,
      requested,
      { limit: limit ? Number(limit) : undefined },
    );

    // `count` alone cannot distinguish "four boards are down" from "no matches", which is how this
    // sub-system read as broken-but-mysterious. The per-source status is the actual diagnosis.
    res.json({
      count: outcome.jobs.length,
      jobs: outcome.jobs,
      search: search ? String(search) : null,
      took_ms: outcome.took_ms,
      sources: outcome.sources,
      summary: {
        healthy: outcome.sources.filter((s) => s.status === 'ok').length,
        empty: outcome.sources.filter((s) => s.status === 'empty').map((s) => s.source),
        failed: outcome.sources.filter((s) => s.status === 'failed').map((s) => s.source),
        unknown: outcome.sources.filter((s) => s.status === 'unknown').map((s) => s.source),
      },
      available_sources: DEFAULT_SOURCES,
    });
  } catch (err) {
    next(err);
  }
});

// Import a job from job board to database
router.post('/import', (req, res) => {
  res.status(201).json(createJobPosting(db, req.body));
});

// Batch import multiple jobs
router.post('/import-batch', (req, res) => {
  const { jobs } = req.body;

  if (!Array.isArray(jobs) || jobs.length === 0) {
    return res.status(400).json({ error: 'jobs array is required' });
  }

  const imported: number[] = [];
  const skipped: string[] = [];
  const importAll = db.transaction(() => {
    for (const job of jobs) {
      if (!job?.title || !job?.description) {
        // A board that returned an empty description used to drop the row in silence.
        skipped.push(String(job?.title ?? job?.url ?? 'unidentified listing'));
        continue;
      }
      const row = createJobPosting(db, {
        title: job.title,
        company: job.company ?? null,
        url: job.url ?? null,
        content: job.description,
      }) as { id: number };
      imported.push(row.id);
    }
  });
  importAll();

  // An empty result set used to build `IN ()`, which SQLite rejects, so a batch with nothing importable 500ed.
  const jobs_list = imported.length
    ? db.prepare(`SELECT * FROM job_postings WHERE id IN (${imported.map(() => '?').join(',')})`).all(...imported)
    : [];

  res.status(201).json({
    imported: imported.length,
    jobs: jobs_list,
    skipped,
  });
});

// Tell a caller which source names are real, and which ones narrow the search to Rust by design,
// before they run a query that quietly returns nothing because of a typo.
router.get('/sources', (_req, res) => {
  res.json({
    sources: DEFAULT_SOURCES.map((key) => ({
      key,
      aliases: Object.entries(SOURCE_ALIASES).filter(([, v]) => v === key).map(([k]) => k),
      rust_only: ['rustjobs', 'letsgerrusty'].includes(key),
    })),
  });
});

export default router;
