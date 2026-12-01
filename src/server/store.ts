import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Comparison, Dataset, DatasetInput, Evaluation, Experiment, ExperimentInput, GenerationMetrics,
  GenerationStatus, LiveDetail, Model, Prompt, PromptInput, PromptVersion, Variant, VersionInput,
} from '../shared/domain.js';
import { ApiError, badRequest } from './errors.js';

type Documents = { prompts: Prompt; datasets: Dataset; evaluations: Evaluation; experiments: Experiment };
export type LiveRequest = {
  id: string; experimentId: string; subject: string; variant: Variant; requestKey: string; fingerprint: string;
  status: 'pending' | GenerationStatus; latencyMs: number | null; inputTokens: number | null; outputTokens: number | null;
};
export const now = () => new Date().toISOString();

export class Store {
  readonly db: DatabaseSync;
  private readonly secret: string;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prompts (id TEXT PRIMARY KEY, document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS datasets (id TEXT PRIMARY KEY, document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS evaluations (id TEXT PRIMARY KEY, document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS experiments (id TEXT PRIMARY KEY, document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS assignments (
        experiment_id TEXT NOT NULL REFERENCES experiments(id),
        subject TEXT NOT NULL,
        variant TEXT NOT NULL CHECK (variant IN ('A', 'B')),
        PRIMARY KEY (experiment_id, subject)
      );
      CREATE TABLE IF NOT EXISTS live_requests (
        id TEXT PRIMARY KEY,
        experiment_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        variant TEXT NOT NULL,
        request_key TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        status TEXT NOT NULL,
        latency_ms INTEGER,
        input_tokens INTEGER,
        output_tokens INTEGER,
        created_at TEXT NOT NULL,
        UNIQUE (experiment_id, request_key),
        FOREIGN KEY (experiment_id, subject) REFERENCES assignments(experiment_id, subject)
      );
      CREATE TABLE IF NOT EXISTS outcomes (
        experiment_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        success INTEGER NOT NULL CHECK (success IN (0, 1)),
        PRIMARY KEY (experiment_id, subject),
        FOREIGN KEY (experiment_id, subject) REFERENCES assignments(experiment_id, subject)
      );
      CREATE INDEX IF NOT EXISTS live_requests_by_variant ON live_requests(experiment_id, variant, status, latency_ms);
      CREATE INDEX IF NOT EXISTS live_requests_by_subject ON live_requests(experiment_id, subject, status);
    `);
    this.db.prepare("INSERT OR IGNORE INTO settings VALUES ('fingerprint_secret', ?)").run(randomBytes(32).toString('hex'));
    this.secret = String(this.db.prepare("SELECT value FROM settings WHERE key = 'fingerprint_secret'").get()?.value);
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get<K extends keyof Documents>(table: K, id: string): Documents[K] {
    const row = this.db.prepare(`SELECT document FROM ${table} WHERE id = ?`).get(id);
    if (!row) throw new ApiError(404, 'not_found', 'This item could not be found.');
    return JSON.parse(String(row.document)) as Documents[K];
  }

  list<K extends keyof Documents>(table: K): Documents[K][] {
    return this.db.prepare(`SELECT document FROM ${table} ORDER BY rowid DESC`).all()
      .map(row => JSON.parse(String(row.document)) as Documents[K]);
  }

  put<K extends keyof Documents>(table: K, item: Documents[K]) {
    this.db.prepare(`INSERT INTO ${table} VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET document = excluded.document`)
      .run(item.id, JSON.stringify(item));
    return item;
  }

  createPrompt(input: PromptInput) {
    const id = randomUUID();
    const { name, description, ...version } = input;
    return this.put('prompts', { id, name, description, createdAt: now(), versions: [this.version(id, 1, version)] });
  }

  version(promptId: string, number: number, input: VersionInput): PromptVersion {
    return { ...input, id: randomUUID(), promptId, number, createdAt: now() };
  }

  addVersion(promptId: string, input: VersionInput) {
    return this.transaction(() => {
      const prompt = this.get('prompts', promptId);
      prompt.versions.unshift(this.version(promptId, prompt.versions.length + 1, input));
      return this.put('prompts', prompt);
    });
  }

  saveDataset(input: DatasetInput, id?: string) {
    if (id) this.get('datasets', id);
    return this.put('datasets', { ...input, id: id ?? randomUUID(), updatedAt: now() });
  }

  comparison(input: { name: string; versionA: string; versionB: string; model: Model }): Comparison {
    if (input.versionA === input.versionB) throw badRequest('Choose two different versions.');
    // Look up both versions in the same prompt so the comparison can vary only the prompt text.
    const prompt = this.list('prompts').find(item => item.versions.some(version => version.id === input.versionA));
    const a = prompt?.versions.find(version => version.id === input.versionA);
    const b = prompt?.versions.find(version => version.id === input.versionB);
    if (!prompt || !a || !b) throw badRequest('Choose two versions of the same prompt.');
    return { name: input.name, promptName: prompt.name, versions: { A: a, B: b }, model: input.model };
  }

  createExperiment(input: ExperimentInput) {
    return this.put('experiments', {
      ...this.comparison(input), id: randomUUID(), createdAt: now(), status: 'draft', splitB: input.splitB, outcome: input.outcome,
    });
  }

  updateExperiment(id: string, input: ExperimentInput) {
    return this.transaction(() => {
      const experiment = this.get('experiments', id);
      if (experiment.status !== 'draft') {
        throw new ApiError(409, 'experiment_locked', 'Experiment settings are locked after activation.');
      }
      return this.put('experiments', {
        ...experiment, ...this.comparison(input), splitB: input.splitB, outcome: input.outcome,
      });
    });
  }

  recoverInterrupted() {
    this.transaction(() => {
      this.db.prepare("UPDATE live_requests SET status = 'interrupted' WHERE status = 'pending'").run();
      const rows = this.db.prepare("SELECT document FROM evaluations WHERE json_extract(document, '$.status') IN ('queued', 'running')").all();
      for (const row of rows) {
        const run = JSON.parse(String(row.document)) as Evaluation;
        this.put('evaluations', { ...run, status: 'interrupted', finishedAt: now() });
      }
    });
  }

  hash(value: string) {
    return createHmac('sha256', this.secret).update(value).digest('hex');
  }

  liveRequest(experimentId: string, requestKey: string): LiveRequest | undefined {
    const row = this.db.prepare(`
      SELECT id, experiment_id AS experimentId, subject, variant, request_key AS requestKey, fingerprint, status,
        latency_ms AS latencyMs, input_tokens AS inputTokens, output_tokens AS outputTokens
      FROM live_requests WHERE experiment_id = ? AND request_key = ?
    `).get(experimentId, requestKey);
    return row as LiveRequest | undefined;
  }

  reserveLive(experiment: Experiment, subject: string, requestKey: string, fingerprint: string) {
    const bucket = parseInt(this.hash(`bucket:${experiment.id}:${subject}`).slice(0, 12), 16) / 2 ** 48;
    const variant = bucket < experiment.splitB / 100 ? 'B' : 'A';
    this.db.prepare('INSERT OR IGNORE INTO assignments VALUES (?, ?, ?)').run(experiment.id, subject, variant);
    const assigned = this.db.prepare('SELECT variant FROM assignments WHERE experiment_id = ? AND subject = ?')
      .get(experiment.id, subject)?.variant as Variant;
    return this.insertLive(experiment.id, subject, assigned, requestKey, fingerprint);
  }

  insertLive(experimentId: string, subject: string, variant: Variant, requestKey: string, fingerprint: string): LiveRequest {
    const request: LiveRequest = {
      id: randomUUID(), experimentId, subject, variant, requestKey, fingerprint,
      status: 'pending', latencyMs: null, inputTokens: null, outputTokens: null,
    };
    this.db.prepare("INSERT INTO live_requests VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?)")
      .run(request.id, experimentId, subject, variant, requestKey, fingerprint, now());
    return request;
  }

  finishLive(id: string, result: Pick<LiveRequest, 'status' | 'latencyMs' | 'inputTokens' | 'outputTokens'>) {
    this.db.prepare('UPDATE live_requests SET status = ?, latency_ms = ?, input_tokens = ?, output_tokens = ? WHERE id = ?')
      .run(result.status, result.latencyMs, result.inputTokens, result.outputTokens, id);
  }

  outcome(experimentId: string, requestId: string, success: boolean) {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT subject FROM live_requests WHERE id = ? AND experiment_id = ? AND status = 'ok'")
        .get(requestId, experimentId);
      if (!row) throw new ApiError(404, 'request_not_found', 'A successful request with this ID could not be found.');
      const subject = String(row.subject);
      const prior = this.db.prepare('SELECT success FROM outcomes WHERE experiment_id = ? AND subject = ?').get(experimentId, subject);
      if (prior && Boolean(prior.success) !== success) {
        throw new ApiError(409, 'outcome_conflict', 'This subject already has a different outcome.');
      }
      this.db.prepare('INSERT OR IGNORE INTO outcomes VALUES (?, ?, ?)').run(experimentId, subject, Number(success));
      return { recorded: true };
    });
  }

  liveDetail(experiment: Experiment): LiveDetail {
    const compute = (variant: Variant) => {
      const engagement = this.db.prepare(`
        SELECT count(*) assigned, count(o.subject) feedback, coalesce(sum(o.success), 0) success
        FROM assignments a LEFT JOIN outcomes o USING (experiment_id, subject)
        WHERE a.experiment_id = ? AND a.variant = ?
      `).get(experiment.id, variant) as { assigned: number; feedback: number; success: number };
      const counts = this.db.prepare(`
        SELECT count(*) calls, count(DISTINCT CASE WHEN status = 'ok' THEN subject END) exposed,
          count(CASE WHEN status = 'ok' THEN 1 END) successful,
          count(CASE WHEN status = 'pending' THEN 1 END) pending,
          count(CASE WHEN input_tokens IS NOT NULL AND output_tokens IS NOT NULL THEN 1 END) usageSamples,
          sum(CASE WHEN output_tokens IS NOT NULL THEN input_tokens END) inputTokens,
          sum(CASE WHEN input_tokens IS NOT NULL THEN output_tokens END) outputTokens
        FROM live_requests WHERE experiment_id = ? AND variant = ?
      `).get(experiment.id, variant) as Omit<GenerationMetrics, 'medianMs' | 'p95Ms' | 'errors'> & { exposed: number };
      const latency = this.db.prepare(`
        WITH ordered AS (
          SELECT latency_ms, row_number() OVER (ORDER BY latency_ms) AS position, count(*) OVER () AS total
          FROM live_requests WHERE experiment_id = ? AND variant = ? AND status = 'ok' AND latency_ms IS NOT NULL
        )
        SELECT round(avg(CASE WHEN position IN ((total + 1) / 2, (total + 2) / 2) THEN latency_ms END)) AS medianMs,
          max(CASE WHEN position = (total * 95 + 99) / 100 THEN latency_ms END) AS p95Ms FROM ordered
      `).get(experiment.id, variant) as Pick<GenerationMetrics, 'medianMs' | 'p95Ms'>;
      return { ...engagement, ...counts, ...latency, errors: counts.calls - counts.successful - counts.pending };
    };
    return { ...experiment, metrics: { A: compute('A'), B: compute('B') } };
  }
}
