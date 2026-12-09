/**
 * One skill vocabulary, shared by the scraper, the ATS validator and the red-team evaluator.
 *
 * Before this, each of them kept its own stopword list and its own idea of what counts as a skill,
 * and the red-team evaluator had no vocabulary at all: it ranked every word in the posting by raw
 * frequency and scored candidates against the top 50. For the anyIP listing that meant the required
 * "skills" included `across`, `faster`, `work`, `ll` and `re` - English glue and split contractions -
 * while `tokio`, `socks5`, `quic` and `tls`, which are the actual requirements, never made the list.
 * Every score that dimension produced was noise, and it looked authoritative because it was a number.
 *
 * Word matching here is whole-token, never substring. `go` must not match `google`, and `rust` must
 * not match `trusted`; the scraper already learned that the hard way against live boards.
 */

// Languages, runtimes and frameworks
const LANGUAGES = [
  'rust', 'typescript', 'javascript', 'python', 'golang', 'go', 'java', 'kotlin', 'swift', 'c++', 'c#',
  'ruby', 'php', 'scala', 'elixir', 'haskell', 'zig', 'dart', 'objective-c', 'clojure', 'erlang', 'ocaml',
  'fsharp', 'vb', 'powershell', 'bash', 'shell', 'sql', 'html', 'css', 'sass', 'less',
];

const FRAMEWORKS = [
  'react', 'vue', 'svelte', 'angular', 'nextjs', 'next.js', 'nuxt', 'remix', 'nodejs', 'node.js', 'deno', 'bun',
  'express', 'fastify', 'nest', 'django', 'flask', 'fastapi', 'rails', 'sinatra', 'spring', 'symfony', 'laravel',
  'dotnet', 'asp.net', 'maui', 'wpf', 'winforms', 'blazor', 'unity', 'unreal', 'godot',
  'vite', 'webpack', 'rollup', 'esbuild', 'tailwind', 'bootstrap', 'material-ui', 'radix',
  'electron', 'tauri', 'flutter', 'react-native', 'xamarin', 'maui',
  'actix', 'axum', 'rocket', 'warp', 'hyper', 'tonic', 'tower', 'serde', 'tokio', 'async-std',
];

const PROTOCOLS_AND_NETWORKING = [
  'tcp', 'udp', 'ip', 'dns', 'tls', 'ssl', 'quic', 'http', 'https', 'http2', 'http/3', 'websocket',
  'socks5', 'socks', 'proxy', 'reverse-proxy', 'load-balancer', 'firewall', 'ddos', 'ssrf',
  'grpc', 'rest', 'graphql', 'soap', 'amqp', 'mqtt', 'smtp', 'imap', 'ssh', 'sftp', 'ftp',
  'protobuf', 'bincode', 'msgpack', 'avro', 'thrift', 'flatbuffers', 'json', 'yaml', 'toml', 'xml',
  'multiplexing', 'multiplexer', 'framing', 'packet', 'datagram', 'socket', 'epoll', 'io_uring', 'kqueue',
  'bgp', 'ospf', 'nat', 'vpn', 'cdn', 'edge', 'geoip', 'geolocation',
];

const INFRASTRUCTURE = [
  'docker', 'kubernetes', 'helm', 'terraform', 'ansible', 'pulumi', 'vagrant', 'nomad', 'mesos',
  'aws', 'gcp', 'azure', 'cloudflare', 'vercel', 'netlify', 'fly.io', 'heroku', 'digitalocean',
  'nginx', 'envoy', 'traefik', 'haproxy', 'serverless', 'lambda', 'faas', 'ebs', 's3', 'ec2',
  'ci/cd', 'ci', 'cd', 'github-actions', 'gitlab-ci', 'jenkins', 'teamcity', 'argocd',
  'linux', 'windows', 'macos', 'unix', 'freebsd', 'posix', 'wasm', 'webassembly', 'wasix', 'wasi', 'no_std',
];

const DATA_STORES = [
  'postgres', 'postgresql', 'mysql', 'mariadb', 'sqlite', 'sqlserver', 'mongodb', 'redis', 'memcached',
  'cassandra', 'scylla', 'dynamodb', 'firestore', 'neo4j', 'clickhouse', 'snowflake', 'bigquery',
  'redshift', 'elasticsearch', 'opensearch', 'kafka', 'kinesis', 'pulsar', 'rabbitmq', 'nats',
  'etcd', 'consul', 'zookeeper', 's3', 'minio', 'blob',
];

const PRACTICES = [
  'microservices', 'monolith', 'event-driven', 'cqrs', 'esm', 'ddd', 'cQRS', 'soa', 'distributed',
  'concurrency', 'parallelism', 'async', 'performance', 'profiling', 'optimization', 'latency',
  'throughput', 'observability', 'monitoring', 'prometheus', 'grafana', 'opentelemetry', 'otel',
  'tracing', 'logging', 'elk', 'datadog', 'sentry', 'newrelic', 'loki', 'jaeger', 'tempo',
  'testing', 'tdd', 'e2e', 'integration-testing', 'unit-testing', 'playwright', 'cypress',
  'selenium', 'vitest', 'jest', 'pytest', 'mocha', 'cucumber', 'mutation-testing', 'fuzzing',
  'security', 'cryptography', 'crypto', 'oauth', 'oidc', 'saml', 'jwt', 'pentesting', 'appsec',
  'iso27001', 'gdpr', 'pci', 'soc2', 'audit', 'compliance', 'rbac', 'abac',
  'agile', 'scrum', 'kanban', 'code-review', 'mentoring', 'oncall', 'sre', 'devops', 'platform-engineering',
  'etl', 'elt', 'airflow', 'dbt', 'spark', 'hadoop', 'databricks', 'beam', 'flink', 'data-pipeline',
  'machine-learning', 'ml', 'ai', 'llm', 'deep-learning', 'pytorch', 'tensorflow', 'jax', 'scikit-learn',
  'pandas', 'numpy', 'nlp', 'computer-vision', 'opencv', 'embedding', 'embeddings', 'rag', 'inference',
  'fine-tuning', 'prompt', 'mcp', 'model-context-protocol', 'agent', 'agentic', 'langchain', 'llamacpp',
  'ollama', 'vllm',
  'git', 'svn', 'mercurial', 'rest-api', 'api', 'sdk', 'cli', 'gui', 'ui', 'ux', 'figma', 'accessibility',
  'scraper', 'scraping', 'crawling', 'ocr', 'pdf', 'document-processing', 'data-extraction',
  'payments', 'billing', 'invoicing', 'accounting', 'erp', 'crm', 'sap', 'salesforce', 'hubspot',
  'shopify', 'stripe', 'quickbooks', 'xero', 'sage', 'pastel', 'auditmate', 'payroll',
  'blockchain', 'ethereum', 'solana', 'web3', 'defi', 'smart-contracts', 'merkle', 'cryptography',
  'robotics', 'embedded', 'firmware', 'rtos', 'ble', 'bluetooth', 'can-bus', 'sensor', 'telemetry',
  'iot', 'gis', 'maps', 'game-engine', 'graphics', 'shader', 'rendering', 'sdf', 'procedural',
  'webgl', 'threejs', 'vulkan', 'opengl', 'directx', 'metal',
];

/** Spellings that mean the same skill, mapped to the canonical term used in the lists above. */
export const SKILL_ALIASES: Record<string, string> = {
  'c++': 'cpp', 'c#': 'csharp', golang: 'go', postgres: 'postgresql', node: 'node.js',
  'async-std': 'async', otel: 'opentelemetry', 'http/3': 'quic', 'ci/cd': 'ci',
  'model-context-protocol': 'mcp', 'reverse-proxy': 'proxy', 'load-balancer': 'load-balancer',
  'next.js': 'nextjs', 'node.js': 'nodejs', 'asp.net': 'dotnet', 'github-actions': 'ci',
};

export const SKILL_VOCABULARY: string[] = [
  ...new Set([
    ...LANGUAGES, ...FRAMEWORKS, ...PROTOCOLS_AND_NETWORKING, ...INFRASTRUCTURE,
    ...DATA_STORES, ...PRACTICES,
  ]),
].sort();

const VOCAB_SET = new Set(SKILL_VOCABULARY);

/**
 * Tokens, keeping the punctuation that makes a skill name itself: c++, c#, node.js, http/3.
 * Splitting on everything non-alphanumeric would turn "c++" into "c" and match half the corpus.
 */
export function skillTokens(input: string): Set<string> {
  return new Set(
    input
      .toLowerCase()
      .replace(/[^a-z0-9+#./-]+/g, ' ')
      .split(' ')
      .map((t) => t.replace(/^[./-]+|[./-]+$/g, ''))
      .filter(Boolean),
  );
}

/** Whole-token containment. Never substring: "rust" must not match "trusted", "go" not "google". */
export function mentionsSkill(text: string, skill: string): boolean {
  const tokens = skillTokens(text);
  const needle = skill.toLowerCase();
  if (tokens.has(needle)) return true;
  const alias = SKILL_ALIASES[needle];
  return !!alias && tokens.has(alias);
}

/**
 * The skills a piece of text actually asks for or claims, restricted to the vocabulary.
 * Replaces "top 50 most frequent words", which returned English glue as requirements.
 */
export function extractSkillKeywords(text: string, limit = 40): string[] {
  if (!text) return [];
  const tokens = skillTokens(text);
  const found: string[] = [];
  for (const token of tokens) {
    const canonical = VOCAB_SET.has(token) ? token : SKILL_ALIASES[token];
    if (canonical && VOCAB_SET.has(canonical) && !found.includes(canonical)) {
      found.push(canonical);
    }
  }
  return found.slice(0, limit);
}
