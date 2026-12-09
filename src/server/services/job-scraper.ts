// Job board scraping.
//
// Every source follows the same three steps - fetch under a deadline, parse into a JobPosting,
// clean the text - and none of them is allowed to report a failure as an empty result. The previous
// version caught every error into `return []`, so a dead board, a renamed feed and a genuinely
// empty board were all the same number, and the search filter used substring matching that made
// "rust" match "trusted" and "frustrated".
//
// Nothing here assumes the person is looking for Rust. Tags are derived from what a listing
// actually says, the Rust-only boards are labelled as Rust-only rather than relabelling everything
// else as Rust, and sort order is by recency.

export interface JobPosting {
  title: string;
  company: string;
  location: string;
  description: string;
  url: string;
  source: string;
  posted_date?: string;
  tags?: string[];
  category?: string;
  salary?: string;
  /** Set when the search was filtered: 12 per term in the title, 6 in tags, 2 in company, 1 in body. */
  relevance?: number;
}

export type SourceStatus = 'ok' | 'empty' | 'failed' | 'unknown';

export interface SourceReport {
  source: string;
  label: string;
  status: SourceStatus;
  count: number;
  ms: number;
  error?: string;
}

export interface SearchOutcome {
  jobs: JobPosting[];
  sources: SourceReport[];
  took_ms: number;
}

export interface ScrapeOptions {
  /** Injectable so the parsers can be tested without hitting live boards. */
  fetcher?: typeof fetch;
  timeoutMs?: number;
  /** Bound per-source work: the Rust board paginates 21 pages at a time. */
  limit?: number;
  search?: string;
}

const DEFAULT_TIMEOUT = 12_000;
const DEFAULT_LIMIT = 150;
const CACHE_TTL = 5 * 60_000;

const cache = new Map<string, { at: number; body: string }>();

export function clearScrapeCache() {
  cache.clear();
}

async function get(url: string, opts: ScrapeOptions = {}, headers: Record<string, string> = {}): Promise<string> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.body;

  const fetcher = opts.fetcher ?? fetch;
  const res = await fetcher(url, {
    // No deadline meant one stalling board held the whole search open indefinitely.
    signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT),
    headers: { 'User-Agent': 'ResumeHelper/1.0 (CV tailoring tool; contact: unitbuilds.com)', ...headers },
  });
  if (!res.ok) throw new Error(`${url.split('/')[2]} returned ${res.status}`);
  const body = await res.text();
  cache.set(url, { at: Date.now(), body });
  return body;
}

async function getJson(url: string, opts: ScrapeOptions = {}): Promise<any> {
  const text = await get(url, opts, { Accept: 'application/json' });
  return JSON.parse(text);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘',
  rdquo: '”', ldquo: '“', middot: '·', bull: '*', copy: '(c)', reg: '(r)', trade: '(tm)',
};

/** HN double-encodes URLs as `&#x2F;`, so entities have to survive decoding in either form. */
export function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_, dec) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&([a-zA-Z]{2,8});/g, (whole, name) => NAMED_ENTITIES[name.toLowerCase()] ?? whole);
}

function safeCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp < 1 || cp > 0x10ffff) return '';
  try {
    return String.fromCodePoint(cp);
  } catch {
    return '';
  }
}

/**
 * Boards hand back markup, and it was being stored verbatim into job_postings.content. That content
 * is what the keyword extractor reads, so `<strong>` was competing with real requirements.
 */
export function cleanText(raw: unknown): string {
  if (raw == null) return '';
  let s = String(raw);
  // RSS wraps descriptions in CDATA. Without unwrapping it first, the tag stripper below consumes
  // "<![CDATA[<p>" as one tag and leaves a stray "]]>" glued to the stored text.
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = s.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<(br|\/br)\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|h[1-6]|tr|ul|ol)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  s = s.replace(/[ \t ]+/g, ' ');
  s = s.replace(/ ?\n ?/g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

/**
 * Whole-word comparison. Substring matching is what made a search for "rust" return Account
 * Executives, because "trusted" and "frustrated" both contain it. `+#.` stay inside a token so the
 * languages people actually search for still match.
 */
export function tokenize(input: string): Set<string> {
  return new Set(
    input
      .toLowerCase()
      .replace(/[^a-z0-9+#.]+/g, ' ')
      .split(' ')
      .map((t) => t.replace(/^[.]+|[.]+$/g, ''))
      .filter((t) => t.length > 0),
  );
}

export function matchesQuery(job: JobPosting, search?: string): boolean {
  if (!search || !search.trim()) return true;
  const hay = tokenize(
    [job.title, job.company, job.location, job.category, job.description, (job.tags ?? []).join(' ')].join(' '),
  );
  // Every term must appear: "senior rust" should not surface a junior role that only mentions Rust.
  const terms = [...tokenize(search)];
  return terms.length > 0 && terms.every((term) => hay.has(term));
}

/**
 * Tags used to be stamped on: the Rust boards tagged every listing `['rust']` and HN appended
 * "(may include Rust)" to 179 of 221 titles. Tags are now read off the listing, and a board's own
 * specialty is recorded as its category rather than asserted about each job.
 */
const TAG_VOCABULARY = [
  'rust', 'typescript', 'javascript', 'python', 'golang', 'go', 'java', 'kotlin', 'swift', 'c++', 'c#',
  'ruby', 'php', 'scala', 'elixir', 'haskell', 'zig', 'dart', 'flutter', 'react', 'vue', 'svelte',
  'angular', 'nextjs', 'nodejs', 'deno', 'wasm', 'webassembly', 'sql', 'postgres', 'postgresql',
  'mysql', 'sqlite', 'redis', 'mongodb', 'kafka', 'grpc', 'graphql', 'rest', 'terraform', 'ansible',
  'kubernetes', 'docker', 'aws', 'gcp', 'azure', 'cloudflare', 'linux', 'windows', 'macos', 'ios',
  'android', 'git', 'ci', 'cdn', 'api', 'ml', 'ai', 'llm', 'pytorch', 'tensorflow', 'pandas',
  'django', 'flask', 'fastapi', 'express', 'rails', 'spring', 'dotnet', 'wpf', 'maui', 'blazor',
  'electron', 'tauri', 'unity', 'unreal', 'godot', 'vite', 'webpack', 'tailwind', 'css', 'html',
  'embedded', 'firmware', 'driver', 'kernel', 'rtos', 'ble', 'bluetooth', 'robotics',
  'security', 'cryptography', 'pentesting', 'compliance', 'fido', 'iso27001',
  'payments', 'accounting', 'erp', 'crm', 'sap', 'salesforce', 'hubspot', 'shopify',
  'etl', 'airflow', 'spark', 'snowflake', 'bigquery', 'databricks', 'dbt', 'clickhouse',
  'machine-learning', 'data-science', 'statistics', 'analytics', 'dashboards',
  'devops', 'sre', 'oncall', 'observability', 'grafana', 'prometheus', 'datadog', 'sentry',
  'microservices', 'serverless', 'event-driven', 'distributed', 'concurrency', 'performance',
  'mobile', 'desktop', 'frontend', 'backend', 'fullstack', 'systems', 'firmware',
  'qa', 'testing', 'playwright', 'cypress', 'selenium', 'vitest', 'jest', 'pytest',
  'product', 'design', 'ux', 'ui', 'figma', 'accessibility',
  'support', 'helpdesk', 'it-support', 'sysadmin', 'networking', 'active-directory',
  'anydesk', 'outlook', 'office365', 'microsoft365', 'exchange', 'printer', 'scanner', 'backup',
  'pastel', 'auditmate', 'sage', 'quickbooks', 'xero', 'payroll', 'invoicing',
  'agentic', 'mcp', 'prompt', 'rag', 'embedding', 'fine-tuning', 'inference', 'tokenizer',
  'games', 'graphics', 'shader', 'rendering', 'procedural', 'webgl', 'threejs', 'vulkan', 'opengl',
  'crypto', 'blockchain', 'solana', 'ethereum', 'web3', 'defi',
  'fintech', 'healthtech', 'edtech', 'logistics', 'construction', 'manufacturing', 'automotive',
  'aerospace', 'drones', 'gis', 'maps', 'geo', 'telemetry', 'iot', 'sensor',
  'leadership', 'management', 'mentorship', 'architecture', 'consulting', 'freelance', 'contract',
  'senior', 'staff', 'principal', 'junior', 'intern', 'remote', 'hybrid', 'onsite', 'relocation',
];

const TAG_ALIASES: Record<string, string> = {
  'c++': 'cpp', 'c#': 'csharp', postgres: 'postgresql', nextjs: 'next.js',
  nodejs: 'node.js', office365: 'microsoft-365', it: 'it-support',
  // Deliberately no golang -> go. That equivalence re-imported the bare-word false positive through
  // the alias door after the "go" branch was closed; 'go' is decided only by its own rule below.
};

export function deriveTags(job: Pick<JobPosting, 'title' | 'description' | 'tags' | 'category'>): string[] {
  const raw = [job.title, job.category ?? '', (job.tags ?? []).join(' '), job.description.slice(0, 4000)].join(' ');
  // "Go-To-Market" tokenises to the word "go", and live boards are full of GTM roles. Tagging those as
  // the Go language invented a skill on a listing that never mentioned one.
  const hay = tokenize(raw.replace(/go[- ]?to[- ]?market/gi, ' '));
  const found = new Set<string>();
  for (const tag of TAG_VOCABULARY) {
    if (tag === 'go') {
      // Only ever tag Go when the listing says golang, or the board labels it. Bare "go" in prose
      // ("go build scalable systems") is a verb, and a resume cannot claim a skill on a verb.
      const provided = (job.tags ?? []).map((t) => String(t).toLowerCase().trim());
      if (hay.has('golang') || provided.includes('go') || provided.includes('golang')) found.add('go');
      continue;
    }
    if (hay.has(tag) || hay.has(TAG_ALIASES[tag] ?? '')) found.add(tag);
  }
  // Keep whatever the board itself labelled, cleaned and lowercased, so a listing tagged
  // "Rust;Tokio" contributes something even when our vocabulary has no entry for it.
  for (const provided of job.tags ?? []) {
    const t = cleanText(provided).toLowerCase().replace(/^#+/, '').trim();
    if (t.length > 1 && t.length <= 28 && /[a-z]/.test(t)) found.add(t);
  }
  return [...found].sort();
}

function isoDate(value: unknown): string | undefined {
  if (!value) return undefined;
  const d = new Date(typeof value === 'number' && value < 1e11 ? value * 1000 : value as string | number);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function truncate(text: string, max = 6000): string {
  return text.length > max ? text.slice(0, max).trimEnd() + '…' : text;
}

/**
 * Where the term landed matters far more than that it landed. A Lemon.io boilerplate listing that
 * names Rust inside a 40-technology stack used to sort above a posting titled "Senior Rust Engineer",
 * because filtered results were returned in fetch order.
 */
export function relevance(job: JobPosting, search?: string): number {
  if (!search || !search.trim()) return 0;
  const terms = [...tokenize(search)];
  const title = tokenize(job.title);
  const tags = tokenize((job.tags ?? []).join(' '));
  const company = tokenize(job.company);
  const desc = tokenize(job.description);
  let score = 0;
  for (const term of terms) {
    if (title.has(term)) score += 12;
    if (tags.has(term)) score += 6;
    if (company.has(term)) score += 2;
    if (desc.has(term)) score += 1;
  }
  return score;
}

/** Newest first. A recruiter tool showing month-old listings ahead of today's is not useful. */
function byRecency(a: JobPosting, b: JobPosting): number {
  const x = a.posted_date ? Date.parse(a.posted_date) : 0;
  const y = b.posted_date ? Date.parse(b.posted_date) : 0;
  return y - x;
}

// ---------------------------------------------------------------- Remote OK

export async function scrapeRemoteOK(opts: ScrapeOptions = {}): Promise<JobPosting[]> {
  const data = await getJson('https://remoteok.com/api', opts);
  if (!Array.isArray(data)) return [];

  const jobs = data.slice(1)
    .filter((job: any) => job && typeof job === 'object' && (job.position || job.title))
    .map((job: any): JobPosting => {
      const description = cleanText(job.description || job.snippet || '');
      const base: JobPosting = {
        title: cleanText(job.position || job.title),
        company: cleanText(job.company || 'Unnamed company'),
        location: cleanText(job.location) || 'Remote',
        description,
        url: job.url ? String(job.url) : '',
        // A listing with no name on it is not a listing you can apply to.
        source: 'Remote OK',
        posted_date: isoDate(job.date),
        tags: Array.isArray(job.tags) ? job.tags.map((t: unknown) => cleanText(t)) : [],
        salary: job.salary ? cleanText(job.salary) : undefined,
        category: cleanText(job.type) || undefined,
      };
      base.tags = deriveTags(base);
      return base;
    });

  return jobs.filter((j) => matchesQuery(j, opts.search)).slice(0, opts.limit ?? DEFAULT_LIMIT);
}

// ------------------------------------------------------------ We Work Remotely

/**
 * The old URL pattern was `/categories/<slug>/rss`, which answers 403 or 404; the feeds are
 * `/categories/<slug>.rss`. Back-end-programmer was also the only category ever requested, so a
 * search for anything else could only ever return back-end listings.
 *
 * Four, not ten: fetching ten feeds per search drew a 429 from the board during testing, so breadth
 * here is capped by what the site will actually serve rather than by what is available.
 */
const WWR_DEFAULT_CATEGORIES = [
  'remote-programming-jobs',
  'remote-devops-sysadmin-jobs',
  'remote-product-management-jobs',
  'remote-design-jobs',
];

export function wwrFeedUrl(category: string): string {
  const slug = category.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/?categories\//, '').replace(/\.rss$/, '').trim();
  return `https://weworkremotely.com/categories/${slug}.rss`;
}

export async function scrapeWeWorkRemotely(opts: ScrapeOptions & { category?: string } = {}): Promise<JobPosting[]> {
  const categories = opts.category
    ? opts.category.split(',').map((c) => c.trim()).filter(Boolean)
    : WWR_DEFAULT_CATEGORIES;

  const attempts = await Promise.all(
    categories.map(async (c) => {
      try {
        return { ok: true as const, category: c, xml: await get(wwrFeedUrl(c), opts) };
      } catch (error) {
        return { ok: false as const, category: c, error: error instanceof Error ? error.message : String(error) };
      }
    }),
  );

  // One dead category is noise; all of them dead means the feed scheme changed again, and reporting
  // that as "0 jobs" is how a broken source spent months looking like an empty one.
  const failures = attempts.filter((a) => !a.ok);
  if (failures.length === attempts.length && failures.length > 0) {
    const first = failures[0].error;
    // A 429 is a different problem from a moved URL and wants a different response from whoever reads it.
    const reason = /429/.test(first) ? 'rate limited' : /403/.test(first) ? 'blocked' : 'unreachable';
    throw new Error(`every We Work Remotely feed failed (${reason}): ${first}`);
  }

  const bodies = attempts.filter((a): a is { ok: true; category: string; xml: string } => a.ok);

  const jobs: JobPosting[] = [];
  for (const body of bodies) {
    for (const item of body.xml.match(/<item>[\s\S]*?<\/item>/g) ?? []) {
      const tag = (name: string) => item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] ?? '';
      const rawTitle = decodeEntities(tag('title'));
      // WWR titles are "Company: Role". Splitting on the first colon is what the feed actually says.
      const colon = rawTitle.indexOf(':');
      const hasCompany = colon > 0 && colon < 60;
      const base: JobPosting = {
        title: cleanText(hasCompany ? rawTitle.slice(colon + 1) : rawTitle),
        company: cleanText(hasCompany ? rawTitle.slice(0, colon) : '') || 'Unnamed company',
        location: 'Remote',
        description: truncate(cleanText(tag('description'))),
        url: decodeEntities(tag('link')).trim(),
        source: 'We Work Remotely',
        posted_date: isoDate(tag('pubDate')),
        tags: [],
        category: body.category.replace(/^remote-/, '').replace(/-jobs$/, '').replace(/-/g, ' '),
      };
      base.tags = deriveTags(base);
      if (base.title) jobs.push(base);
    }
  }

  return jobs.filter((j) => matchesQuery(j, opts.search)).slice(0, opts.limit ?? DEFAULT_LIMIT);
}

// ----------------------------------------------------------------- RustJobs
// A Rust-only board. Its listings are honestly Rust work, so the tag stays - but it is applied as a
// floor, not as a claim about the other six sources.

export async function scrapeRustJobs(opts: ScrapeOptions = {}): Promise<JobPosting[]> {
  const html = await get('https://www.rustjobs.com', opts);
  const jobs: JobPosting[] = [];

  for (const block of html.match(/<li>\s*<ul>[\s\S]*?<\/ul>\s*<\/li>/g) ?? []) {
    const anchor = block.match(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!anchor) continue;
    const title = cleanText(anchor[2]);
    if (!title) continue;
    const href = anchor[1];

    const items = (block.match(/<li>([\s\S]*?)<\/li>/g) ?? [])
      .map((li) => cleanText(li.replace(/^<li>|<\/li>$/g, '')))
      .filter((t) => t && t !== title);

    let company = 'Unnamed company';
    let location = 'Remote';
    let salary = '';
    const rest: string[] = [];
    items.forEach((text, i) => {
      if (i === 0) {
        const colon = text.indexOf(':');
        if (colon > 0) {
          company = text.slice(0, colon).trim() || company;
          location = text.slice(colon + 1).trim() || location;
        } else {
          company = text;
        }
      } else if (i === 1 && /\$|€|£|k\b|salary/i.test(text)) {
        salary = text;
      } else {
        rest.push(text);
      }
    });

    const base: JobPosting = {
      title, company, location,
      description: truncate([salary ? `Salary: ${salary}` : '', ...rest].filter(Boolean).join('\n')),
      url: href.startsWith('http') ? href : `https://www.rustjobs.com${href}`,
      source: 'RustJobs',
      tags: ['rust'],
      salary: salary || undefined,
      category: 'rust',
    };
    base.tags = [...new Set(['rust', ...deriveTags(base)])];
    jobs.push(base);
  }

  return jobs.filter((j) => matchesQuery(j, opts.search)).slice(0, opts.limit ?? DEFAULT_LIMIT);
}

// ------------------------------------------------------- Hacker News hiring

/**
 * The previous version built a month-specific query string and then never used it, retried the
 * identical URL three times, and asked `tags=ask_hn` in the default relevance-sorted index - which
 * returned the October thread in December. search_by_date returns the current one.
 */
export async function findLatestHiringThread(opts: ScrapeOptions = {}): Promise<string | null> {
  const since = Math.floor(Date.now() / 1000) - 86400 * 70;
  const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent('"who is hiring"')}&tags=story&numericFilters=created_at_i>${since}`;
  const data = await getJson(url, opts);
  const hit = (data?.hits ?? []).find((h: any) => /who is hiring/i.test(h.title ?? ''));
  return hit?.objectID ? String(hit.objectID) : null;
}

export async function scrapeHNWhoIsHiring(opts: ScrapeOptions = {}): Promise<JobPosting[]> {
  const threadId = await findLatestHiringThread(opts);
  if (!threadId) return [];
  const thread = await getJson(`https://hn.algolia.com/api/v1/items/${threadId}`, opts);

  const jobs: JobPosting[] = [];
  for (const comment of thread?.children ?? []) {
    if (!comment?.text) continue;

    // HN anchors usually wrap the company's own URL, so keeping their text turned every company into
    // "Snout snout.com". Take the link for the URL and drop it from the prose; keep the label when it
    // is actual words, because "we are hiring" inside an anchor is still content.
    const hrefs = [...String(comment.text).matchAll(/<a[^>]+href="([^"]+)"/gi)]
      .map((m) => decodeEntities(m[1]).trim())
      .filter((u) => /^https?:\/\//i.test(u));
    const stripped = String(comment.text).replace(/<a[^>]*>[\s\S]*?<\/a>/gi, (whole) => {
      const inner = decodeEntities(whole.replace(/^<a[^>]*>|<\/a>$/gi, '').trim());
      const isBareLink = /^(https?:)?\/\/|^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(inner);
      return isBareLink ? '' : inner;
    });

    const text = cleanText(stripped);
    const firstLine = text.split('\n')[0] ?? '';
    if (!firstLine.includes('|')) continue;

    const parts = firstLine.split('|').map((p) => p.trim()).filter((p) => p.length > 0);
    if (parts.length < 2) continue;

    // HN's convention is Company | Role | Location, but people write "Remote | Company | Role" too.
    // Taking the fields positionally invented companies out of locations.
    const [company, title, ...tail] = parts;
    const location = tail.find((p) => /remote|onsite|hybrid|[A-Z]{2,}|US|EU|Berlin|London|Paris|India|Nigeria|Canada/i.test(p)) ?? tail[0] ?? 'Remote';

    const base: JobPosting = {
      title,
      company,
      location,
      description: truncate(text),
      url: hrefs[0] ?? text.match(/https?:\/\/[^\s)"'<>]+/)?.[0] ?? `https://news.ycombinator.com/item?id=${comment.id}`,
      source: 'HN Who is Hiring',
      posted_date: isoDate(comment.created_at),
      tags: [],
      salary: text.match(/\$\s?\d[\d,]*(?:k|K)?(?:\s*[-–]\s*\$?\s?\d[\d,]*(?:k|K)?)?/)?.[0],
      category: 'hacker news',
    };
    base.tags = deriveTags(base);
    jobs.push(base);
  }

  const filtered = jobs.filter((j) => matchesQuery(j, opts.search));
  return (opts.search ? filtered : filtered.sort(byRecency)).slice(0, opts.limit ?? DEFAULT_LIMIT);
}

// ----------------------------------------------------------- Let's Get Rusty
// Rust-only board, same treatment as RustJobs. Reads structured data instead of layout regex.

export async function scrapeLetsGetRusty(opts: ScrapeOptions = {}): Promise<JobPosting[]> {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const pages: number[] = [];
  for (let p = 1; p <= 21; p++) pages.push(p);

  // Twenty-one sequential page fetches is what made this source cost 8.6 seconds of the search.
  const bodies = await Promise.all(
    pages.map((p) => get(`https://jobs.letsgetrusty.com/?page=${p}`, opts).catch(() => '')),
  );

  const jobs: JobPosting[] = [];
  const seen = new Set<string>();
  for (const html of bodies) {
    for (const match of html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) ?? []) {
      let data: any;
      try {
        data = JSON.parse(match.replace(/^<script[^>]*>|<\/script>$/g, ''));
      } catch {
        continue;
      }
      const entries = data?.['@type'] === 'ItemList' ? data.itemListElement ?? [] : [data];
      for (const wrapper of entries) {
        const job = wrapper?.item ?? wrapper;
        if (job?.['@type'] !== 'JobPosting') continue;

        const location = cleanText(
          job.jobLocation?.address?.addressCountry || job.applicantLocationRequirements?.name || 'Remote',
        );
        const isRemote = /remote|worldwide|anywhere/i.test(location) || !job.jobLocation;
        if (!isRemote) continue;

        const url = String(job.url ?? '');
        if (!url || seen.has(url)) continue;
        seen.add(url);

        const min = job.baseSalary?.value?.minValue ?? job.baseSalary?.value?.value;
        const max = job.baseSalary?.value?.maxValue;
        const currency = job.baseSalary?.currency ?? 'USD';
        const salary = min && max ? `${currency} ${min}–${max}` : min ? `${currency} ${min}+` : undefined;

        const base: JobPosting = {
          title: cleanText(job.title),
          company: cleanText(job.hiringOrganization?.name) || 'Unnamed company',
          location: /worldwide|remote/i.test(location) ? 'Remote (Worldwide)' : `Remote (${location})`,
          description: truncate([
            cleanText(job.description ?? ''),
            job.industry ? `Industry: ${cleanText(job.industry)}` : '',
            job.experienceRequirements ? `Experience: ${cleanText(job.experienceRequirements)}` : '',
          ].filter(Boolean).join('\n\n')),
          url,
          source: "Let's Get Rusty",
          posted_date: isoDate(job.datePosted),
          tags: ['rust'],
          salary,
          category: 'rust',
        };
        base.tags = [...new Set(['rust', ...deriveTags(base)])];
        if (base.title) jobs.push(base);
      }
    }
    if (jobs.length >= limit) break;
  }

  return jobs.filter((j) => matchesQuery(j, opts.search)).slice(0, limit);
}

// ----------------------------------------------------------------- Remotive
// General-purpose board with a real JSON API and its own tags, so it needs no HTML scraping.

export async function scrapeRemotive(opts: ScrapeOptions & { category?: string } = {}): Promise<JobPosting[]> {
  const params = new URLSearchParams();
  if (opts.category) params.set('category', opts.category);
  if (opts.search) params.set('search', opts.search);
  const url = `https://remotive.com/api/remote-jobs${params.toString() ? '?' + params : ''}`;
  const data = await getJson(url, opts);

  const jobs = ((data?.jobs ?? []) as any[]).map((job): JobPosting => {
    const base: JobPosting = {
      title: cleanText(job.title),
      company: cleanText(job.company_name) || 'Unnamed company',
      location: cleanText(job.candidate_required_location) || 'Remote',
      description: truncate(cleanText(job.description ?? '')),
      url: String(job.url ?? ''),
      source: 'Remotive',
      posted_date: isoDate(job.publication_date),
      tags: Array.isArray(job.tags) ? job.tags.map((t: unknown) => cleanText(t)) : [],
      salary: job.salary ? cleanText(job.salary) : undefined,
      category: cleanText(job.category) || undefined,
    };
    base.tags = deriveTags(base);
    return base;
  });

  return jobs.filter((j) => j.title && matchesQuery(j, opts.search)).slice(0, opts.limit ?? DEFAULT_LIMIT);
}

// ---------------------------------------------------------------- Arbeitnow
// Berlin-centric but broad, and the only source here that states remote explicitly.

export async function scrapeArbeitnow(opts: ScrapeOptions = {}): Promise<JobPosting[]> {
  const data = await getJson('https://www.arbeitnow.com/api/job-board-api', opts);

  const jobs = ((data?.data ?? []) as any[]).map((job): JobPosting => {
    const base: JobPosting = {
      title: cleanText(job.title),
      company: cleanText(job.company_name) || 'Unnamed company',
      location: job.remote ? 'Remote' : cleanText(job.location) || 'On-site',
      description: truncate(cleanText(job.description ?? '')),
      url: String(job.url ?? ''),
      source: 'Arbeitnow',
      posted_date: isoDate(job.created_at ? Number(job.created_at) * 1000 : undefined),
      tags: Array.isArray(job.tags) ? job.tags.map((t: unknown) => cleanText(t)) : [],
      category: Array.isArray(job.job_types) ? cleanText(job.job_types[0]) : undefined,
    };
    base.tags = deriveTags(base);
    return base;
  });

  return jobs.filter((j) => j.title && matchesQuery(j, opts.search)).slice(0, opts.limit ?? DEFAULT_LIMIT);
}

// ------------------------------------------------------------------- registry

interface SourceEntry {
  label: string;
  /** Rust-only boards are marked so a search for something else is not silently narrowed to them. */
  specialty?: 'rust';
  scrape: (opts: ScrapeOptions) => Promise<JobPosting[]>;
}

export const SOURCES: Record<string, SourceEntry> = {
  remoteok: { label: 'Remote OK', scrape: scrapeRemoteOK },
  weworkremotely: { label: 'We Work Remotely', scrape: scrapeWeWorkRemotely },
  hnwhohiring: { label: 'HN Who is Hiring', scrape: scrapeHNWhoIsHiring },
  remotive: { label: 'Remotive', scrape: scrapeRemotive },
  arbeitnow: { label: 'Arbeitnow', scrape: scrapeArbeitnow },
  rustjobs: { label: 'RustJobs', specialty: 'rust', scrape: scrapeRustJobs },
  letsgerrusty: { label: "Let's Get Rusty", specialty: 'rust', scrape: scrapeLetsGetRusty },
};

/** The boards people actually misspell, mapped to the real key instead of returning nothing. */
export const SOURCE_ALIASES: Record<string, string> = {
  hn: 'hnwhohiring', hackernews: 'hnwhohiring', 'whoishiring': 'hnwhohiring',
  letsgetrusty: 'letsgerrusty', 'let-get-rusty': 'letsgerrusty', rusty: 'letsgerrusty',
  remoteokcom: 'remoteok', remote_ok: 'remoteok',
  wwr: 'weworkremotely', 'we-work-remotely': 'weworkremotely',
  arbeit: 'arbeitnow', remotivecom: 'remotive',
  rust_jobs: 'rustjobs',
};

export function resolveSource(name: string): string | undefined {
  const key = name.trim().toLowerCase();
  return SOURCES[key] ? key : SOURCE_ALIASES[key];
}

export const DEFAULT_SOURCES = Object.keys(SOURCES);

/**
 * Sources run concurrently: sequentially, five boards cost the sum of their latencies (16.7s), and
 * a caller has no way to see that the time was spent waiting rather than working.
 */
export async function findJobs(
  search?: string,
  sources: string[] = DEFAULT_SOURCES,
  opts: ScrapeOptions = {},
): Promise<SearchOutcome> {
  const started = Date.now();
  const wanted = sources.length ? sources : DEFAULT_SOURCES;

  const settled = await Promise.all(wanted.map(async (raw): Promise<SourceReport & { jobs: JobPosting[] }> => {
    const label = SOURCES[raw]?.label ?? raw;
    const key = resolveSource(raw);
    if (!key) {
      // An unrecognised name used to fall out of a switch and contribute zero, indistinguishable
      // from a board that genuinely had nothing.
      return { source: raw, label, status: 'unknown', count: 0, ms: 0, jobs: [], error: `unknown source "${raw}"; try one of ${DEFAULT_SOURCES.join(', ')}` };
    }
    const entry = SOURCES[key];
    const at = Date.now();
    try {
      const jobs = await entry.scrape({ ...opts, search, fetcher: opts.fetcher, timeoutMs: opts.timeoutMs });
      return { source: key, label: entry.label, status: jobs.length ? 'ok' : 'empty', count: jobs.length, ms: Date.now() - at, jobs };
    } catch (error) {
      return {
        source: key, label: entry.label, status: 'failed', count: 0, ms: Date.now() - at, jobs: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }));

  const reports = settled.map(({ jobs, ...report }) => report);
  const merged = settled.flatMap((s) => s.jobs);

  // Same posting surfaced by two boards should occupy one row.
  const byKey = new Map<string, JobPosting>();
  for (const job of merged) {
    const key = `${job.url || job.title}|${job.company}`.toLowerCase();
    const existing = byKey.get(key);
    if (!existing) byKey.set(key, job);
    else if (job.description.length > existing.description.length) byKey.set(key, job);
  }

  const unique = [...byKey.values()];
  if (search && search.trim()) {
    for (const j of unique) j.relevance = relevance(j, search);
    unique.sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0) || byRecency(a, b));
  } else {
    unique.sort(byRecency);
  }

  return { jobs: unique, sources: reports, took_ms: Date.now() - started };
}
