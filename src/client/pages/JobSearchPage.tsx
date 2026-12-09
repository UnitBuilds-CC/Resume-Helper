import { api } from '../hooks/api';
import { useState } from 'react';
import { useToast } from '../components/Toast';

interface JobResult {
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
}

interface SourceReport {
  source: string;
  label: string;
  status: 'ok' | 'empty' | 'failed' | 'unknown';
  count: number;
  ms: number;
  error?: string;
}

const ALL_SOURCES = ['remoteok', 'weworkremotely', 'hnwhohiring', 'remotive', 'arbeitnow', 'rustjobs', 'letsgerrusty'];
const SOURCE_LABELS: Record<string, string> = {
  remoteok: 'Remote OK',
  weworkremotely: 'We Work Remotely',
  hnwhohiring: 'HN Who is Hiring',
  remotive: 'Remotive',
  arbeitnow: 'Arbeitnow',
  rustjobs: 'RustJobs (Rust only)',
  letsgerrusty: "Let's Get Rusty (Rust only)",
};

export default function JobSearchPage() {
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const [sources, setSources] = useState<Record<string, boolean>>(
    Object.fromEntries(ALL_SOURCES.map((k) => [k, true])),
  );
  const [results, setResults] = useState<JobResult[]>([]);
  const [report, setReport] = useState<SourceReport[]>([]);
  const [tookMs, setTookMs] = useState(0);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [importing, setImporting] = useState<Set<number>>(new Set());
  const [imported, setImported] = useState<Set<number>>(new Set());

  async function doSearch() {
    setLoading(true);
    setSearched(true);
    setImported(new Set());
    const activeSources = Object.entries(sources).filter(([, v]) => v).map(([k]) => k).join(',');
    if (!activeSources) {
      toast('Pick at least one job board', 'error');
      setLoading(false);
      return;
    }
    try {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      params.set('sources', activeSources);
      const res = await api(`/api/job-search/search?${params}`);
      // api() hands back the raw Response; a 5xx used to fall into the catch and look like a network
      // failure while a JSON error body looked like "no jobs".
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        setResults([]);
        setReport([]);
        toast(data?.error ?? `Search failed (${res.status})`, 'error');
        return;
      }
      setResults(data.jobs || []);
      setReport(data.sources || []);
      setTookMs(data.took_ms || 0);
      const failed = (data.sources || []).filter((s: SourceReport) => s.status === 'failed');
      if (failed.length) {
        toast(`${failed.map((s: SourceReport) => s.label).join(', ')} did not respond`, 'error');
      }
    } catch {
      setResults([]);
      setReport([]);
      toast('Could not reach the job boards', 'error');
    }
    setLoading(false);
  }

  async function importJob(job: JobResult, index: number) {
    setImporting(prev => new Set(prev).add(index));
    try {
      const res = await api('/api/job-search/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: job.title,
          company: job.company,
          url: job.url,
          content: job.description,
        }),
      });
      if (res.ok) {
        setImported(prev => new Set(prev).add(index));
      }
    } catch {}
    setImporting(prev => { const n = new Set(prev); n.delete(index); return n; });
  }

  async function importSelected(selected: number[]) {
    const jobs = selected.map(i => results[i]).filter(j => j.title && j.description);
    if (jobs.length === 0) return;
    setLoading(true);
    try {
      const res = await api('/api/job-search/import-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobs }),
      });
      if (res.ok) {
        const data = await res.json();
        const newImported = new Set(imported);
        selected.forEach(i => newImported.add(i));
        setImported(newImported);
      }
    } catch {}
    setLoading(false);
  }

  function stripHtml(html: string): string {
    return html.replace(/<[^>]*>/g, '').replace(/&[^;]+;/g, ' ').trim();
  }

  const [selected, setSelected] = useState<Set<number>>(new Set());

  function toggleSelect(index: number) {
    setSelected(prev => {
      const n = new Set(prev);
      if (n.has(index)) n.delete(index); else n.add(index);
      return n;
    });
  }

  function toggleSelectAll() {
    if (selected.size === results.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(results.map((_, i) => i)));
    }
  }

  return (
    <div>
      <div className="mb-6">
        <h2 className="page-title">Job Search</h2>
        <p className="text-sapphire-400 text-sm mt-1">Find jobs from remote boards and import them to your pipeline.</p>
      </div>

      <div className="card p-5 mb-6">
        <div className="flex flex-wrap gap-3 mb-4">
          <input
            placeholder="Search terms (e.g. Rust engineer, frontend developer)"
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && doSearch()}
            className="input flex-1 min-w-[200px]"
          />
          <button onClick={doSearch} disabled={loading} className="btn-primary disabled:opacity-50">
            {loading ? 'Searching...' : 'Search'}
          </button>
        </div>
        <div className="flex gap-4 flex-wrap">
          {ALL_SOURCES.map((key) => (
            <label key={key} className="flex items-center gap-2 text-sm text-sapphire-600 cursor-pointer">
              <input
                type="checkbox"
                checked={sources[key]}
                onChange={e => setSources({ ...sources, [key]: e.target.checked })}
                className="rounded border-cream-300 text-teal-500 focus:ring-teal-500"
              />
              {SOURCE_LABELS[key] ?? key}
            </label>
          ))}
        </div>

        {searched && !loading && report.length > 0 && (
          <div className="flex flex-wrap gap-2 mt-4 pt-4 border-t border-cream-200">
            {report.map((s) => (
              <span
                key={s.source}
                title={s.error ?? undefined}
                className={`px-2.5 py-1 rounded-md text-xs font-medium ${
                  s.status === 'ok' ? 'bg-teal-50 text-teal-700'
                    : s.status === 'empty' ? 'bg-cream-100 text-sapphire-400'
                    : 'bg-terra-50 text-terra-700'
                }`}
              >
                {s.label}: {s.status === 'failed' ? 'unreachable' : s.status === 'unknown' ? 'unknown source' : `${s.count}`}
                {s.status === 'ok' && ` · ${s.ms}ms`}
              </span>
            ))}
            <span className="text-xs text-sapphire-400 self-center">{tookMs}ms total</span>
          </div>
        )}
      </div>

      {searched && !loading && results.length === 0 && (
        <div className="card p-8 text-center">
          {report.some((s) => s.status === 'failed' || s.status === 'unknown') ? (
            <>
              <p className="text-terra-700 font-medium mb-1">Some boards did not answer.</p>
              <p className="text-sapphire-400 text-sm">
                {report.filter((s) => s.status === 'failed' || s.status === 'unknown')
                  .map((s) => `${s.label}: ${s.error ?? 'no response'}`).join('  ·  ')}
              </p>
            </>
          ) : (
            <p className="text-sapphire-400">No listings matched. Every selected board answered but returned nothing — try fewer words, or more sources.</p>
          )}
        </div>
      )}

      {results.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-sm text-sapphire-600 cursor-pointer">
                <input type="checkbox" checked={selected.size === results.length && results.length > 0} onChange={toggleSelectAll} className="rounded border-cream-300 text-teal-500 focus:ring-teal-500" />
                Select all
              </label>
              <span className="text-sm text-sapphire-400">{results.length} jobs found</span>
            </div>
            {selected.size > 0 && (
              <button onClick={() => importSelected(Array.from(selected))} className="btn-primary text-sm">
                Import {selected.size} selected
              </button>
            )}
          </div>

          <div className="space-y-3">
            {results.map((job, i) => (
              <div key={i} className={`card p-5 group ${imported.has(i) ? 'opacity-60' : ''}`}>
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={selected.has(i)}
                    onChange={() => toggleSelect(i)}
                    className="mt-1 rounded border-cream-300 text-teal-500 focus:ring-teal-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-medium text-sapphire-800">{job.title}</h3>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-teal-50 text-teal-600 border border-teal-300/20">{job.source}</span>
                      {imported.has(i) && <span className="text-xs px-2 py-0.5 rounded-full bg-mint-50 text-mint-600 border border-mint-300/20">Imported</span>}
                    </div>
                    <div className="flex items-center gap-2 text-sm text-sapphire-400 mt-0.5">
                      <span>{job.company}</span>
                      {job.location && <span className="text-sapphire-300">|</span>}
                      {job.location && <span>{job.location}</span>}
                      {job.posted_date && <span className="text-sapphire-300">|</span>}
                      {job.posted_date && <span>{new Date(job.posted_date).toLocaleDateString()}</span>}
                    </div>
                    <p className="text-sm text-sapphire-400 mt-2 line-clamp-3">{stripHtml(job.description).substring(0, 300)}</p>
                    {job.tags && job.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-2">
                        {job.tags.slice(0, 6).map((tag, j) => (
                          <span key={j} className="text-xs px-1.5 py-0.5 rounded bg-cream-100 text-sapphire-500">{tag}</span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex gap-2 shrink-0">
                    {job.url && (
                      <a href={job.url} target="_blank" rel="noopener noreferrer" className="text-xs text-teal-600 hover:text-teal-700 px-2 py-1">View</a>
                    )}
                    {!imported.has(i) && (
                      <button
                        onClick={() => importJob(job, i)}
                        disabled={importing.has(i)}
                        className="text-xs btn-secondary px-2 py-1 disabled:opacity-50"
                      >
                        {importing.has(i) ? '...' : 'Import'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
