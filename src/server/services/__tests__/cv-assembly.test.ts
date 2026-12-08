import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'resume-helper-assembly-'));

type DB = import('better-sqlite3').Database;
let db: DB;

beforeAll(async () => {
  db = (await import('../../db.js')).default as unknown as DB;
});

async function mods() {
  const [assembly, postings, blocks] = await Promise.all([
    import('../cv-assembly.js'),
    import('../job-posting-store.js'),
    import('../block-store.js'),
  ]);
  return { ...assembly, ...postings, ...blocks };
}

describe('assembleCv', () => {
  it('assembles stored content into a new version, in the order picked', async () => {
    const { assembleCv, createJobPosting, createBlock } = await mods();
    const posting = (createJobPosting(db, { title: 'Rust Engineer', company: 'Acme', content: 'Rust, APIs, tests.' }) as any).id as number;
    const first = (createBlock(db, { title: 'Alpha engine', content: 'Built the alpha.' }) as any).id as number;
    const second = (createBlock(db, { title: 'Beta service', content: 'Shipped the beta.' }) as any).id as number;

    const result = assembleCv(db, { job_posting_id: posting, block_ids: [second, first] }) as any;
    expect(result.version).toBe(1);
    expect(result.blocks_used).toBe(2);

    const row = db.prepare('SELECT content FROM compiled_cvs WHERE id = ?').get(result.id) as { content: string };
    expect(row.content).toContain('# ');
    expect(row.content).toContain('## Key Achievements');
    // Order is a decision the caller makes, not something the database should decide.
    expect(row.content.indexOf('Beta service')).toBeLessThan(row.content.indexOf('Alpha engine'));
    expect(row.content).toContain('Shipped the beta.');

    const again = assembleCv(db, { job_posting_id: posting, block_ids: [first] }) as any;
    expect(again.version).toBe(2);
  });

  it('refuses an empty selection, an unknown posting and an unknown block', async () => {
    const { assembleCv, createJobPosting, StoreError } = await mods();
    const posting = (createJobPosting(db, { title: 'Engineer', company: 'Beta', content: 'Builds.' }) as any).id as number;

    expect(() => assembleCv(db, { job_posting_id: posting, block_ids: [] })).toThrow(/at least one achievement block/);
    expect(() => assembleCv(db, { job_posting_id: 987654, block_ids: [1] })).toThrow(/does not exist/);
    expect(() => assembleCv(db, { job_posting_id: posting, block_ids: [987654] })).toThrow(/block_ids references unknown id/);
    expect(() => assembleCv(db, { job_posting_id: posting, block_ids: [1], system_ids: [987654] })).toThrow(/system_ids references unknown id/);
    expect(StoreError).toBeDefined();
  });

  it('honours the education and employment switches', async () => {
    const { assembleCv, createJobPosting, createBlock } = await mods();
    const posting = (createJobPosting(db, { title: 'Engineer', company: 'Gamma', content: 'Builds.' }) as any).id as number;
    const block = (createBlock(db, { title: 'Only block', content: 'Only content.' }) as any).id as number;
    db.prepare('INSERT INTO employment (company, title, start_date, end_date, description) VALUES (?,?,?,?,?)')
      .run('Fictional Systems CC', 'Engineer', 'January 2024', 'December 2025', 'ERP.');

    const withJob = assembleCv(db, { job_posting_id: posting, block_ids: [block] }) as any;
    const textWith = (db.prepare('SELECT content FROM compiled_cvs WHERE id = ?').get(withJob.id) as any).content;
    expect(textWith).toContain('## Professional Experience');

    const withoutJob = assembleCv(db, { job_posting_id: posting, block_ids: [block], include_employment: false }) as any;
    const textWithout = (db.prepare('SELECT content FROM compiled_cvs WHERE id = ?').get(withoutJob.id) as any).content;
    expect(textWithout).not.toContain('## Professional Experience');
  });

  // Last in the file on purpose: the employment row turns grounding on for the shared database, and the
  // tests above were written while there were no periods to contradict.
  it('forwards acknowledge, so a refused assembly has the way out it advertises', async () => {
    const { assembleCv, createJobPosting, createBlock } = await mods();
    const posting = (createJobPosting(db, { title: 'Engineer', company: 'Epsilon', content: 'Builds.' }) as any).id as number;
    db.prepare('INSERT INTO employment (company, title, start_date, end_date) VALUES (?,?,?,?)')
      .run('Fictional Systems CC', 'Engineer', '2020-01-01', '2021-12-31');

    // Acknowledged on the way in, so the block itself is stored; the CV that repeats it is the second test.
    const stale = (createBlock(db, {
      title: 'Earlier work', content: 'Delivered the gateway in 2016.', acknowledge: 'confirmed_change',
    }) as any).id as number;

    // createCompiledCv grounds the assembled markdown, and dropping the field here made the refusal
    // tell the caller to resend with acknowledge to a caller that had already sent it.
    expect(() => assembleCv(db, { job_posting_id: posting, block_ids: [stale] })).toThrow(/2016/);

    const saved = assembleCv(db, {
      job_posting_id: posting, block_ids: [stale], acknowledge: 'confirmed_change',
    }) as any;
    expect(saved.id).toBeGreaterThan(0);
    const text = (db.prepare('SELECT content FROM compiled_cvs WHERE id = ?').get(saved.id) as any).content;
    expect(text).toContain('Delivered the gateway in 2016.');
  });

  it('never writes a bare null into the CV, and renders a day-precision date as a date', async () => {
    const { assembleCv, createJobPosting, createBlock } = await mods();
    const posting = (createJobPosting(db, { title: 'Engineer', company: 'Zeta', content: 'Builds.' }) as any).id as number;
    const block = (createBlock(db, { title: 'Clean block', content: 'No dates here at all.' }) as any).id as number;
    db.prepare('INSERT INTO employment (company, title, start_date, end_date, start_precision, description) VALUES (?,?,?,?,?,?)')
      .run('Fictional Systems CC', 'Engineer', '2020-01-01', null, 'day', null);

    const cv = assembleCv(db, { job_posting_id: posting, block_ids: [block] }) as any;
    const text = (db.prepare('SELECT content FROM compiled_cvs WHERE id = ?').get(cv.id) as any).content;
    // description is nullable and every neighbour on the line was guarded, so a missing one exported
    // a standalone "null" paragraph into the PDF a recruiter opens.
    expect(text).not.toMatch(/^null$/m);
    expect(text).toContain('January 1, 2020');
    expect(text).not.toMatch(/[A-Z][a-z]+ 20\d{2}-\d{2}-\d{2}/);
    // Employment used to render the start alone while education rendered a range, leaving an open-ended
    // role and a finished one indistinguishable to whoever reads the CV.
    expect(text).toContain('January 1, 2020 - Present');
  });

  // The two halves of the product disagreed: the assembler called the section "Technical Systems" and
  // the validator only accepts skill, technologies or stack, so every assembled CV failed a check the
  // validator itself labels critical. This pins the two together.
  it('emits a skills heading its own ATS validator accepts', async () => {
    const { assembleCv, createJobPosting, createBlock } = await mods();
    const ats = await import('../ats-validator.js');
    const posting = (createJobPosting(db, { title: 'Engineer', company: 'Eta', content: 'Builds.' }) as any).id as number;
    const block = (createBlock(db, { title: 'Systems block', content: 'Owned the ingest service end to end.' }) as any).id as number;
    const sys = Number(db.prepare('INSERT INTO systems (name, description, industry) VALUES (?,?,?)')
      .run('Rust', 'Async runtime and service layer work.', 'software').lastInsertRowid);

    const cv = assembleCv(db, { job_posting_id: posting, block_ids: [block], system_ids: [sys] }) as any;
    const text = (db.prepare('SELECT content FROM compiled_cvs WHERE id = ?').get(cv.id) as any).content;
    expect(text).toContain('## Technical Skills');

    const skills = ats.checkRequiredSections(text).find((r) => r.check === 'Skills Section');
    expect(skills?.status).toBe('pass');
  });

  // Picking blocks alone is the normal path from the UI and from compile_cv_from_blocks. It used to
  // drop the skills section, which the validator calls critical, so the default compile always failed.
  it('infers the systems of the chosen blocks when the caller names none', async () => {
    const { assembleCv, createJobPosting, createBlock } = await mods();
    const ats = await import('../ats-validator.js');
    const posting = (createJobPosting(db, { title: 'Engineer', company: 'Theta', content: 'Builds.' }) as any).id as number;
    const sys = Number(db.prepare('INSERT INTO systems (name, description, industry) VALUES (?,?,?)')
      .run('Elixir', 'Fault-tolerant process supervision.', 'software').lastInsertRowid);
    const block = (createBlock(db, {
      title: 'Supervision rewrite', content: 'Replaced the restart script with a supervision tree.',
      system_ids: [sys],
    }) as any).id as number;

    const cv = assembleCv(db, { job_posting_id: posting, block_ids: [block] }) as any;
    const text = (db.prepare('SELECT content FROM compiled_cvs WHERE id = ?').get(cv.id) as any).content;
    expect(text).toContain('## Technical Skills');
    expect(text).toContain('Elixir');
    expect(ats.checkRequiredSections(text).find((r) => r.check === 'Skills Section')?.status).toBe('pass');

    // Explicitly passing an empty list must still mean "no systems", not "infer them".
    const bare = assembleCv(db, { job_posting_id: posting, block_ids: [block], system_ids: [] }) as any;
    const bareText = (db.prepare('SELECT content FROM compiled_cvs WHERE id = ?').get(bare.id) as any).content;
    expect(bareText).not.toContain('## Technical Skills');
  });
});
