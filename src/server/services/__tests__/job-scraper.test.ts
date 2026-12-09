import { describe, it, expect, beforeEach } from 'vitest';
import {
  cleanText,
  decodeEntities,
  deriveTags,
  findJobs,
  matchesQuery,
  resolveSource,
  scrapeHNWhoIsHiring,
  scrapeRemoteOK,
  scrapeWeWorkRemotely,
  tokenize,
  wwrFeedUrl,
  clearScrapeCache,
  type JobPosting,
} from '../job-scraper.js';

/**
 * The scraper had no tests at all, because it called fetch directly and could only be graded against
 * live boards. Every case below runs on a fake fetcher with recorded URLs, so the parsers are testable
 * and a board going outage cannot make the suite red.
 */

const job = (over: Partial<JobPosting>): JobPosting => ({
  title: 'Engineer',
  company: 'Acme',
  location: 'Remote',
  description: '',
  url: 'https://x.test/1',
  source: 'test',
  ...over,
});

describe('whole-word matching', () => {
  it('does not match a substring inside an unrelated word', () => {
    // This is the bug that made a "rust" search return Account Executives: every one of those
    // descriptions contained "trusted", "trustworthy" or "frustrated".
    expect(matchesQuery(job({ description: 'We are a trusted partner you can trust' }), 'rust')).toBe(false);
    expect(matchesQuery(job({ description: 'Users were frustrated by the rollout' }), 'rust')).toBe(false);
    expect(matchesQuery(job({ title: 'Senior Rust Engineer' }), 'rust')).toBe(true);
  });

  it('is case and punctuation insensitive', () => {
    expect(matchesQuery(job({ title: 'RUST DEV' }), 'rust')).toBe(true);
    expect(matchesQuery(job({ description: 'Writes Rust.' }), 'rust')).toBe(true);
  });

  it('keeps ++, # and . inside a token so language names survive', () => {
    expect(matchesQuery(job({ description: 'Modern C++ and C# services' }), 'c++')).toBe(true);
    expect(matchesQuery(job({ description: 'Modern C++ and C# services' }), 'c#')).toBe(true);
    expect(matchesQuery(job({ description: 'node.js backend' }), 'node.js')).toBe(true);
    expect(matchesQuery(job({ description: 'a nodejs wrapper' }), 'node.js')).toBe(false);
  });

  it('requires every term, so "senior rust" will not match a Rust intern role', () => {
    const senior = job({ title: 'Senior Rust Engineer' });
    const intern = job({ title: 'Rust Intern' });
    expect(matchesQuery(senior, 'senior rust')).toBe(true);
    expect(matchesQuery(intern, 'senior rust')).toBe(false);
    // An empty or whitespace-only query matches everything rather than nothing.
    expect(matchesQuery(intern, '   ')).toBe(true);
  });

  it('searches tags and location, not just prose', () => {
    expect(matchesQuery(job({ tags: ['terraform'] }), 'terraform')).toBe(true);
    expect(matchesQuery(job({ location: 'Berlin, Germany' }), 'berlin')).toBe(true);
  });

  it('tokenize splits on separators but preserves intra-token punctuation', () => {
    expect([...tokenize('C++ / node.js full-stack')].sort()).toEqual(['c++', 'full', 'node.js', 'stack']);
  });
});

describe('text cleaning', () => {
  it('strips markup and decodes entities, including the double-encoded slashes HN produces', () => {
    expect(cleanText('<p>We hire <strong>Rust</strong> devs</p>')).toBe('We hire Rust devs');
    expect(cleanText('https:&#x2F;&#x2F;snout.com')).toBe('https://snout.com');
    expect(cleanText('A &amp; B')).toBe('A & B');
    // Script bodies are code, not prose: dropping the element and its contents is the point.
    expect(cleanText('style <script>alert(1)</script>')).toBe('style');
    expect(cleanText('<![CDATA[<p>wrapped]]>')).toBe('wrapped');
  });

  it('decodes named, decimal and hex entities', () => {
    expect(decodeEntities('&mdash; &#8212; &#x2014;')).toBe('— — —');
    expect(decodeEntities('&notarealentity;')).toBe('&notarealentity;');
    // A codepoint outside the valid range must not throw the whole scrape down.
    expect(decodeEntities('&#1114112;')).toBe('');
  });

  it('does not stamp a technology a listing never mentions', () => {
    const tags = deriveTags(job({ title: 'Frontend Developer', description: 'React and TypeScript for our dashboard' }));
    expect(tags).toContain('react');
    expect(tags).toContain('typescript');
    expect(tags).not.toContain('rust');
  });

  it('does not read the Go language out of a go-to-market role', () => {
    // Caught in live output: every Arbeitnow GTM listing came back tagged "go, golang".
    const gtm = deriveTags(job({
      title: 'Go-To-Market Strategy Associate',
      description: 'Help our go to market motion go build pipeline adoption.',
    }));
    expect(gtm).not.toContain('go');
    expect(gtm).not.toContain('golang');

    // A listing that names the language, or a board that labels it, still counts.
    expect(deriveTags(job({ description: 'golang services for streaming' }))).toContain('go');
    expect(deriveTags(job({ title: 'Engineer', tags: ['Go'] }))).toContain('go');
  });
});

// ------------------------------------------------------------------ fixtures

const REMOTEOK = JSON.stringify([
  { last_updated: 1 },
  { position: 'Staff Rust Engineer', company: 'Ferrous', location: 'Remote', description: '<p>Own our <b>Rust</b> storage engine. Trusted by many.</p>', url: 'https://remoteok.com/r/1', date: '2026-12-01', tags: ['rust'] },
  { position: 'Commercial Account Executive', company: 'UiPath', location: 'US', description: '<p>A trusted, trustworthy sales role.</p>', url: 'https://remoteok.com/r/2', date: '2026-12-02', tags: ['sales'] },
  { position: 'Platform Engineer', company: 'Basalt', description: '<p>Rust, Kubernetes and Terraform.</p>', url: 'https://remoteok.com/r/3', date: '2026-11-20', tags: [] },
]);

function wwrRss(title: string, link: string, desc: string, pub: string) {
  return `<?xml version="1.0"?><rss version="2.0"><channel>${
    `<item><title>${title}</title><link>${link}</link><description><![CDATA[${desc}]]></description><pubDate>${pub}</pubDate></item>`
  }</channel></rss>`;
}

const WWR_PROGRAMMING = wwrRss(
  'Helios: Senior Backend Engineer',
  'https://weworkremotely.com/remote-jobs/helios-backend&amp;x=1',
  '<h2>About</h2><p>Python and Postgres at scale. We are a trusted platform.</p>',
  'Mon, 01 Dec 2026 09:00:00 +0000',
);

const HN_SEARCH = JSON.stringify({
  hits: [
    { objectID: '50716606', title: 'Ask HN: Who is hiring? (December 2026)', created_at: '2026-12-01T00:00:00Z' },
  ],
});

const HN_THREAD = JSON.stringify({
  title: 'Ask HN: Who is hiring? (December 2026)',
  children: [
    {
      id: 1, created_at: '2026-12-01T10:00:00Z',
      // HTML and entities exactly as the Algolia item API returns them.
      text: 'Snout <a href="https:&#x2F;&#x2F;snout.com" rel="nofollow">snout.com</a> | Senior Rust Engineer | Remote | $180k<br/>We write Rust all day.',
    },
    {
      id: 2, created_at: '2026-12-02T10:00:00Z',
      text: 'Ledgerline | .NET Accountant Developer | Berlin, Germany | Full remote<br/>C# and SQL.',
    },
    { id: 3, created_at: '2026-12-03T10:00:00Z', text: 'just chatting, no pipe here' },
  ],
});

/** Routes a fake URL to a body, recording every request the scraper makes. */
function fakeFetch(routes: Array<[RegExp, string | Error]>): { fetcher: typeof fetch; calls: string[]; signals: Array<AbortSignal | undefined> } {
  const calls: string[] = [];
  const signals: Array<AbortSignal | undefined> = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push(u);
    signals.push(init?.signal ?? undefined);
    for (const [pattern, body] of routes) {
      if (pattern.test(u)) {
        if (body instanceof Error) throw body;
        return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) } as Response;
      }
    }
    return { ok: false, status: 404, text: async () => 'not found', json: async () => ({}) } as Response;
  }) as unknown as typeof fetch;
  return { fetcher, calls, signals };
}

beforeEach(() => clearScrapeCache());

describe('Remote OK', () => {
  const routes: Array<[RegExp, string]> = [[/remoteok\.com\/api/, REMOTEOK]];

  it('drops the metadata row and returns real listings', async () => {
    const { fetcher } = fakeFetch(routes);
    const jobs = await scrapeRemoteOK({ fetcher });
    expect(jobs).toHaveLength(3);
    expect(jobs.map((j) => j.title)).not.toContain(undefined);
  });

  it('stores clean text, not markup', async () => {
    const { fetcher } = fakeFetch(routes);
    const jobs = await scrapeRemoteOK({ fetcher });
    const first = jobs.find((j) => j.company === 'Ferrous')!;
    expect(first.description).toBe('Own our Rust storage engine. Trusted by many.');
  });

  it('passes a deadline to every request', async () => {
    const { fetcher, signals } = fakeFetch(routes);
    await scrapeRemoteOK({ fetcher });
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it('returns only genuine Rust roles for search=rust', async () => {
    const { fetcher } = fakeFetch(routes);
    const jobs = await scrapeRemoteOK({ fetcher, search: 'rust' });
    // The old code returned the Account Executive here because "trusted" contains "rust".
    expect(jobs.map((j) => j.company).sort()).toEqual(['Basalt', 'Ferrous']);
    expect(jobs.some((j) => j.company === 'UiPath')).toBe(false);
  });
});

describe('We Work Remotely', () => {
  it('uses the .rss pattern the site actually serves', () => {
    // /categories/<slug>/rss answers 403 or 404; the feed is <slug>.rss
    expect(wwrFeedUrl('remote-programming-jobs')).toBe('https://weworkremotely.com/categories/remote-programming-jobs.rss');
    expect(wwrFeedUrl('https://weworkremotely.com/categories/remote-design-jobs.rss')).toBe('https://weworkremotely.com/categories/remote-design-jobs.rss');
  });

  it('splits the "Company: Role" title convention and decodes the link', async () => {
    const { fetcher } = fakeFetch([[/remote-programming-jobs\.rss/, WWR_PROGRAMMING], [/.*/, '<?xml version="1.0"?><rss><channel></channel></rss>']]);
    const jobs = await scrapeWeWorkRemotely({ fetcher, category: 'remote-programming-jobs' });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].company).toBe('Helios');
    expect(jobs[0].title).toBe('Senior Backend Engineer');
    expect(jobs[0].url).toContain('&x=1');
    // cleanText turns the closing </h2> into a line break, so assert the content survives rather
    // than pinning the exact whitespace shape an exporter would normalise anyway.
    expect(jobs[0].description).toContain('Python and Postgres at scale');
    expect(jobs[0].description).not.toMatch(/[<>]/);
  });

  it('names a rate limit rather than calling it unreachable', async () => {
    // Both are "every feed failed", but they want opposite responses from whoever is reading the report.
    const { fetcher } = fakeFetch([[/weworkremotely/, new Error('weworkremotely.com returned 429')]]);
    await expect(scrapeWeWorkRemotely({ fetcher })).rejects.toThrow(/rate limited/);

    const down = fakeFetch([[/weworkremotely/, new Error('weworkremotely.com returned 503')]]);
    await expect(scrapeWeWorkRemotely({ fetcher: down.fetcher })).rejects.toThrow(/unreachable/);
  });

  it('does not claim Rust for a listing that only says trusted', async () => {
    const { fetcher } = fakeFetch([[/remote-programming-jobs\.rss/, WWR_PROGRAMMING]]);
    const jobs = await scrapeWeWorkRemotely({ fetcher, category: 'remote-programming-jobs', search: 'rust' });
    expect(jobs).toHaveLength(0);
    const python = await scrapeWeWorkRemotely({ fetcher, category: 'remote-programming-jobs', search: 'python' });
    expect(python).toHaveLength(1);
  });
});

describe('HN Who is Hiring', () => {
  const routes: Array<[RegExp, string]> = [
    [/search_by_date/, HN_SEARCH],
    [/\/items\/50716606/, HN_THREAD],
  ];

  it('queries search_by_date so the current month wins', async () => {
    const { fetcher, calls } = fakeFetch(routes);
    await scrapeHNWhoIsHiring({ fetcher });
    expect(calls[0]).toContain('search_by_date');
    // The old code asked tags=ask_hn in the relevance-sorted index and got the October thread in December.
    expect(calls[0]).not.toContain('algolia.com/api/v1/search?');
  });

  it('produces clean companies and never appends an invented Rust claim', async () => {
    const { fetcher } = fakeFetch(routes);
    const jobs = await scrapeHNWhoIsHiring({ fetcher });
    expect(jobs).toHaveLength(2); // the pipe-less comment is not a job
    expect(jobs.every((j) => !/<|&#/.test(j.company))).toBe(true);
    expect(jobs.find((j) => j.company === 'Ledgerline')!.title).toBe('.NET Accountant Developer');
    // 179 of 221 titles used to get "(may include Rust)" bolted on. No listing should carry it.
    expect(jobs.every((j) => !j.title.includes('may include Rust'))).toBe(true);
    const ledger = jobs.find((j) => j.company === 'Ledgerline')!;
    expect(ledger.tags).toContain('c#');
    expect(ledger.tags).not.toContain('rust');
  });

  it('filters by whole word when a search is given', async () => {
    const { fetcher } = fakeFetch(routes);
    const jobs = await scrapeHNWhoIsHiring({ fetcher, search: 'rust' });
    expect(jobs.map((j) => j.company)).toEqual(['Snout']);
  });

  it('returns nothing rather than throwing when no thread is found', async () => {
    const { fetcher } = fakeFetch([[/search_by_date/, JSON.stringify({ hits: [] })]]);
    await expect(scrapeHNWhoIsHiring({ fetcher })).resolves.toEqual([]);
  });
});

describe('findJobs reporting', () => {
  it('labels an unrecognised source instead of silently returning zero', async () => {
    const { fetcher, calls } = fakeFetch([[/never/, '']]);
    const out = await findJobs(undefined, ['letsgetrusty-typo-xyz'], { fetcher });
    expect(out.jobs).toEqual([]);
    expect(out.sources[0].status).toBe('unknown');
    expect(out.sources[0].error).toContain('unknown source');
    // An unknown name must not touch the network.
    expect(calls).toHaveLength(0);
  });

  it('accepts the spellings people actually type', () => {
    expect(resolveSource('letsgetrusty')).toBe('letsgerrusty');
    expect(resolveSource('hn')).toBe('hnwhohiring');
    expect(resolveSource('WWV') ?? null).toBeNull();
    expect(resolveSource('remoteok')).toBe('remoteok');
  });

  it('reports a failing board as failed, and keeps the others', async () => {
    const { fetcher } = fakeFetch([
      [/remoteok\.com\/api/, REMOTEOK],
      [/weworkremotely/, new Error('ETIMEDOUT')],
    ]);
    const out = await findJobs(undefined, ['remoteok', 'weworkremotely'], { fetcher });
    const byKey = Object.fromEntries(out.sources.map((s) => [s.source, s]));
    expect(byKey.remoteok.status).toBe('ok');
    expect(byKey.remoteok.count).toBe(3);
    expect(byKey.weworkremotely.status).toBe('failed');
    expect(byKey.weworkremotely.error).toContain('ETIMEDOUT');
    expect(out.jobs).toHaveLength(3);
  });

  it('distinguishes an empty board from a broken one', async () => {
    const { fetcher } = fakeFetch([[/weworkremotely/, '<?xml version="1.0"?><rss><channel></channel></rss>']]);
    const out = await findJobs(undefined, ['weworkremotely'], { fetcher });
    expect(out.sources[0].status).toBe('empty');
    expect(out.sources[0].count).toBe(0);
  });

  it('runs the boards concurrently, so the cost is the slowest rather than the sum', async () => {
    let live = 0;
    let peak = 0;
    const slow = (async (url: string | URL | Request) => {
      live += 1;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 60));
      live -= 1;
      const u = String(url);
      const body = /remoteok/.test(u) ? REMOTEOK : '<?xml version="1.0"?><rss><channel></channel></rss>';
      return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) } as Response;
    }) as unknown as typeof fetch;

    const out = await findJobs(undefined, ['remoteok', 'weworkremotely', 'hnwhohiring'], { fetcher: slow });
    expect(peak).toBeGreaterThan(1);
    expect(out.sources).toHaveLength(3);
    // Three boards at 60ms each cost 180ms sequentially. Generous margin so a loaded runner cannot
    // turn this into a flake, while a regression back to sequential would still fail it.
    expect(out.took_ms).toBeLessThan(150);
  });

  it('deduplicates the same posting arriving from two boards, keeping the fuller description', async () => {
    const dupe = JSON.stringify([
      { x: 1 },
      { position: 'Staff Rust Engineer', company: 'Ferrous', location: 'Remote', description: 'Short.', url: 'https://remoteok.com/r/1', date: '2026-12-01', tags: [] },
    ]);
    const other = wwrRss('Ferrous: Staff Rust Engineer', 'https://remoteok.com/r/1', 'A much longer description of the same job.', 'Mon, 07 Dec 2026 09:00:00 +0000');
    const { fetcher } = fakeFetch([[/remoteok/, dupe], [/weworkremotely/, other]]);
    const out = await findJobs(undefined, ['remoteok', 'weworkremotely'], { fetcher });
    const matches = out.jobs.filter((j) => j.url === 'https://remoteok.com/r/1');
    expect(matches).toHaveLength(1);
    expect(matches[0].description.length).toBeGreaterThan('Short.'.length);
  });

  it('ranks a titled role above a boilerplate listing that merely mentions the term', async () => {
    // Real shape of the problem: a staffing posting that names Rust inside a 40-technology stack used
    // to sort above "Senior Rust Engineer", because filtered results came back in fetch order.
    const body = JSON.stringify([
      { meta: 1 },
      { position: 'Full Stack Developer', company: 'Staffing Co', location: 'Remote', description: '<p>Our clients use React, Angular, Vue, Rust, Go, Elixir and more.</p>', url: 'https://remoteok.com/a', date: '2026-12-08', tags: [] },
      { position: 'Senior Rust Engineer', company: 'Ferrous', location: 'Remote', description: '<p>Own the storage engine.</p>', url: 'https://remoteok.com/b', date: '2026-12-01', tags: ['rust'] },
    ]);
    const { fetcher } = fakeFetch([[/remoteok/, body]]);
    const out = await findJobs('rust', ['remoteok'], { fetcher });
    expect(out.jobs).toHaveLength(2);
    expect(out.jobs[0].title).toBe('Senior Rust Engineer');
    expect((out.jobs[0].relevance ?? 0)).toBeGreaterThan((out.jobs[1].relevance ?? 0));
  });

  it('orders an undated search by recency', async () => {
    const { fetcher } = fakeFetch([[/remoteok/, REMOTEOK]]);
    const out = await findJobs(undefined, ['remoteok'], { fetcher });
    const dates = out.jobs.map((j) => j.posted_date).filter(Boolean) as string[];
    expect(dates).toEqual([...dates].sort().reverse());
  });
});
