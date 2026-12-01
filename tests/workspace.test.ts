import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import type { Dataset, Evaluation, LiveDetail, LiveResponse, Prompt } from '../src/shared/domain.js';
import { scoreRules } from '../src/shared/domain.js';
import { evaluationMetrics, generationMetrics } from '../src/shared/metrics.js';
import { createApp } from '../src/server/app.js';
import { ApiError, renderPrompt } from '../src/server/errors.js';
import { Live } from '../src/server/live.js';
import { demoModel, judgeOutputFor, makeGenerator, parseProviderResponse, type Generate } from '../src/server/providers.js';
import { Store } from '../src/server/store.js';

const token = 'integration-test-local-token-length-32';
const answer = { status: 'ok', output: 'private response 760883', latencyMs: 40, inputTokens: 15, outputTokens: 4 } as const;

async function startHttp(options: Parameters<typeof createApp>[0]) {
  const workspace = await createApp(options);
  const server = createServer(workspace.app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  async function request(path: string, options?: { method?: string; headers?: Record<string, string>; body?: unknown }) {
    const response = await fetch(origin + '/api' + path, {
      method: options?.method,
      headers: { ...(options?.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...options?.headers },
      body: options?.body === undefined ? undefined : JSON.stringify(options.body),
    });
    return { status: response.status, body: await response.json() };
  }
  return { ...workspace, request, async stop() {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await workspace.close();
  } };
}

function baseline(store: Store) {
  const prompt = store.createPrompt({ name: 'Prompt', description: '', text: 'Earlier {{message}}', note: '' });
  const versions = store.addVersion(prompt.id, { text: 'Updated {{message}}', note: 'Change' }).versions;
  return { name: 'Comparison', versionA: versions[1].id, versionB: versions[0].id, model: demoModel };
}

async function until<T>(load: () => Promise<T>, predicate: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = await load();
    if (predicate(value)) return value;
    await delay(15);
  }
  throw new Error('Timed out waiting for the workspace state.');
}

test('renders once and scores text and JSON rules with explicit denominators', () => {
  assert.equal(renderPrompt('{{ a }}: {{b}} / {{a}}', { a: '{{b}}', b: 'test' }), '{{b}}: test / {{b}}');
  assert.throws(() => renderPrompt('{{toString}}', {}), /Missing prompt variables/);
  assert.deepEqual(scoreRules(' {"name":"Example"} ', [
    { kind: 'json' }, { kind: 'contains', value: 'example' }, { kind: 'forbids', value: 'NAME' },
    { kind: 'exact', value: '{"name":"Example"}' },
  ]), [true, true, false, true]);
  assert.deepEqual(scoreRules('not JSON', [{ kind: 'json' }]), [false]);
  assert.deepEqual(generationMetrics([answer, { ...answer, latencyMs: 63 }, { ...answer, status: 'refused', latencyMs: 500 }, null]), {
    calls: 4, successful: 2, errors: 1, pending: 1, medianMs: 52, p95Ms: 63, inputTokens: 45, outputTokens: 12, usageSamples: 3,
  });
});

test('parses provider payloads and protects raw provider errors', async () => {
  assert.deepEqual(parseProviderResponse('openai', {
    status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'hello' }] }],
    usage: { input_tokens: 12, output_tokens: 3 },
  }), { status: 'ok', output: 'hello', inputTokens: 12, outputTokens: 3 });
  assert.equal(parseProviderResponse('openai', { output: [{ type: 'message', content: [{ type: 'refusal' }] }] }).status, 'refused');
  assert.deepEqual(parseProviderResponse('anthropic', {
    content: [{ type: 'text', text: 'partial' }], stop_reason: 'max_tokens', usage: {
      input_tokens: 12, output_tokens: 5, cache_creation_input_tokens: 2, cache_read_input_tokens: 3,
    },
  }), { status: 'incomplete', output: 'partial', error: 'The model returned an incomplete response.', inputTokens: 17, outputTokens: 5 });

  const captured: { url: string; init?: RequestInit }[] = [];
  const generate = makeGenerator({ OPENAI_API_KEY: 'fake', ANTHROPIC_API_KEY: 'fake' }, async (url, init) => {
    captured.push({ url: String(url), init });
    return new Response('secret error body', { status: 429 });
  });
  for (const provider of ['openai', 'anthropic'] as const) {
    const result = await generate({ provider, model: 'mock', maxTokens: 512 }, 'private', { schema: { type: 'object' } });
    assert.match(result.error ?? '', /HTTP 429/);
    assert.doesNotMatch(result.error ?? '', /secret/);
  }
  assert.equal(captured[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(captured[1].url, 'https://api.anthropic.com/v1/messages');
  const openai = JSON.parse(String(captured[0].init?.body));
  assert.equal(openai.store, false);
  assert.equal(openai.text.format.type, 'json_schema');
  assert.equal(JSON.parse(String(captured[1].init?.body)).output_config.format.type, 'json_schema');
});

test('validates rubric scores and gives the judge candidate evidence without version metadata', async () => {
  const example = { name: 'Private title', inputs: { message: 'request' }, reference: 'reference', rules: [] };
  const config = { model: 'mock', provider: 'openai', rubric: 'Clarity' } as const;
  const signal = new AbortController().signal;
  const judged = await judgeOutputFor(async (_model, prompt, options) => {
    assert.match(prompt, /reference/);
    assert.match(prompt, /candidate response text/);
    assert.doesNotMatch(prompt, /Private title|versionA|versionB/);
    assert(options?.schema);
    return { ...answer, output: '{"score":4,"rationale":"Clear answer."}' };
  }, config, example, 'candidate response text', signal);
  assert.deepEqual(judged, { score: 4, rationale: 'Clear answer.' });
  const invalid = await judgeOutputFor(async () => ({ ...answer, output: '{"score":6,"rationale":"out of bounds"}' }), config, example, 'text', signal);
  assert('error' in invalid);
});

test('snapshots datasets and versions, balances order, records failures, and saves reviews', async t => {
  const seen: string[] = [];
  const generate: Generate = async (_model, prompt) => {
    seen.push(prompt);
    await delay(10);
    return prompt === 'Earlier second' ? { ...answer, status: 'refused', output: undefined }
      : { ...answer, output: prompt.startsWith('Updated') ? 'specific response' : 'generic response' };
  };
  const server = await startHttp({ path: ':memory:', enableSeed: false, generate });
  t.after(() => server.stop());
  const comparison = baseline(server.store);
  const initial = server.store.list('prompts')[0];
  const dataset = server.store.saveDataset({ name: 'Cases', description: '', cases: ['first', 'second'].map(message => ({
    name: message, inputs: { message }, rules: [{ kind: 'contains', value: 'specific' }],
  })) });
  const started = await server.request('/evaluations', { method: 'POST', body: { ...comparison, datasetId: dataset.id } });
  assert.equal(started.status, 202);
  const path = '/evaluations/' + started.body.id;
  await server.request('/prompts/' + initial.id + '/versions', { method: 'POST', body: { text: initial.versions[1].text, note: 'Restore version 1' } });
  const saved = (await server.request('/prompts/' + initial.id)).body as Prompt;
  assert.deepEqual(saved.versions.map(version => version.number), [3, 2, 1]);
  assert.notEqual(saved.versions[0].id, saved.versions[2].id);
  assert.equal(saved.versions[0].text, saved.versions[2].text);
  await server.request('/datasets/' + dataset.id, { method: 'PUT', body: { ...dataset, cases: [] } });
  assert.equal(((await server.request('/datasets/' + dataset.id)).body as Dataset).cases.length, 0);
  await until(async () => (await server.request(path)).body as Evaluation, run => run.status === 'completed');
  assert.deepEqual(seen, ['Earlier first', 'Updated first', 'Updated second', 'Earlier second']);
  const response = await server.request(path + '/reviews/0', { method: 'PUT', body: { choice: 'left', note: 'Specific.' } });
  assert.equal(response.status, 200);
  const run = response.body as Evaluation;
  const metrics = evaluationMetrics(run);
  assert.equal(run.dataset.cases.length, 2);
  assert.equal(run.versions.A.id, comparison.versionA);
  assert.deepEqual(metrics.paired, { A: 0, B: 1, tie: 0 });
  assert.deepEqual(metrics.human, { A: 0, B: 1, tie: 0 });
  assert.equal(metrics.A.errors, 1);
  assert.equal((await server.request(path + '/reviews/1', { method: 'PUT', body: { choice: 'tie' } })).status, 400);
});

test('preserves finished outputs on cancellation and recovers interrupted records', async t => {
  let calls = 0;
  const generate: Generate = async (_model, _prompt, options) => {
    if (++calls === 1) return answer;
    await delay(10_000, undefined, { signal: options?.signal }).catch(() => {});
    return answer;
  };
  const server = await startHttp({ path: ':memory:', enableSeed: false, generate });
  t.after(() => server.stop());
  const comparison = baseline(server.store);
  const dataset = server.store.saveDataset({ name: 'Cases', description: '', cases: [{ name: 'one', inputs: { message: 'first' }, rules: [] }] });
  const queued = (await server.request('/evaluations', { method: 'POST', body: { ...comparison, datasetId: dataset.id } })).body as Evaluation;
  const path = '/evaluations/' + queued.id;
  const read = async () => (await server.request(path)).body as Evaluation;
  await until(read, value => Boolean(value.results[0]?.A));
  await server.request(path + '/cancel', { method: 'POST' });
  const cancelled = await read();
  assert.equal(cancelled.status, 'cancelled');
  assert(cancelled.results[0].A);
  assert.equal(cancelled.results[0].B, undefined);
  server.store.put('evaluations', { ...cancelled, status: 'running' });
  const experiment = server.store.createExperiment({ ...comparison, splitB: 50, outcome: 'success' });
  const pending = server.store.reserveLive(experiment, 'hash', 'key', 'fingerprint');
  server.store.recoverInterrupted();
  assert.equal(server.store.get('evaluations', queued.id).status, 'interrupted');
  assert.equal(server.store.liveRequest(experiment.id, pending.requestKey)?.status, 'interrupted');
});

test('authenticates live traffic, deduplicates calls, persists assignments, and omits transcripts from disk', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-bench-test-'));
  const path = join(directory, 'bench.sqlite');
  let calls = 0;
  const generate: Generate = async () => { calls += 1; await delay(25); return answer; };
  const options = { path, env: { LIVE_API_TOKEN: token, SEED_DEMO: 'false' }, generate };
  let current = await startHttp(options);
  let stopped = false;
  t.after(async () => {
    if (!stopped) await current.stop();
    await rm(directory, { recursive: true });
  });
  const comparison = baseline(current.store);
  const experiment = (await current.request('/experiments', {
    method: 'POST', body: { ...comparison, splitB: 50, outcome: 'Resolved' },
  })).body as LiveDetail;
  assert.equal(experiment.status, 'draft');
  const detailPath = '/experiments/' + experiment.id;
  const route = '/v1' + detailPath;
  const payload = { subjectId: 'private subject 323557', inputs: { message: 'private input 873902' } };
  const auth = { Authorization: 'Bearer ' + token };
  const request = (key = 'unique-test-request', body = payload) => current.request(route + '/generate', {
    method: 'POST', headers: { ...auth, 'Idempotency-Key': key }, body,
  });
  assert.equal((await current.request(route + '/generate', { method: 'POST', body: payload })).status, 401);
  assert.equal((await current.request('/config', { headers: { Origin: 'https://other.example' } })).status, 403);
  assert.equal((await request()).body.code, 'experiment_inactive');
  const edit = () => current.request(detailPath, { method: 'PUT', body: { ...comparison, splitB: 45, outcome: 'Resolved' } });
  assert.equal((await edit()).body.splitB, 45);
  const change = (status: string) => current.request(detailPath + '/status', { method: 'PUT', body: { status } });
  await change('active');
  assert.equal((await edit()).body.code, 'experiment_locked');
  const [first, replay] = await Promise.all([request(), request()]);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, replay.body);
  assert.equal(calls, 1);
  const response = first.body as LiveResponse;
  assert.equal(response.output, answer.output);
  assert.equal((await request(undefined, { ...payload, inputs: { message: 'different' } })).body.code, 'idempotency_conflict');
  const next = (await request('unique-next')).body as LiveResponse;
  assert.equal(next.variant, response.variant);
  assert.equal(next.versionId, response.versionId);
  assert.notEqual(next.requestId, response.requestId);
  const feedback = (requestId: string, success: boolean) => current.request(route + '/outcomes', {
    method: 'POST', headers: auth, body: { requestId, success },
  });
  assert.equal((await feedback(response.requestId, true)).status, 200);
  assert.equal((await feedback(next.requestId, true)).status, 200);
  assert.equal((await feedback(next.requestId, false)).body.code, 'outcome_conflict');

  for (const databaseFile of await readdir(directory)) {
    const bytes = await readFile(join(directory, databaseFile));
    for (const sensitive of [payload.subjectId, payload.inputs.message, answer.output, 'unique-test-request']) {
      assert(!bytes.includes(sensitive), 'Found live data in ' + databaseFile);
    }
  }
  await current.stop();
  stopped = true;
  current = await startHttp(options);
  stopped = false;
  assert.equal((await request()).body.code, 'replay_expired');
  assert.equal(calls, 2);
  await change('paused');
  assert.equal((await request('paused-key')).body.code, 'experiment_inactive');
  await change('active');
  assert.equal(((await request('after-restart')).body as LiveResponse).variant, response.variant);
  await change('ended');
  assert.equal((await feedback(response.requestId, true)).status, 200);
  assert.equal((await change('active')).body.code, 'invalid_transition');
  const detail = (await current.request(detailPath)).body as LiveDetail;
  assert.equal(detail.metrics[response.variant].assigned, 1);
  assert.equal(detail.metrics[response.variant].calls, 3);
  assert.equal(detail.metrics[response.variant].feedback, 1);
  assert.equal(detail.metrics[response.variant].success, 1);
  assert.equal(detail.metrics[response.variant].medianMs, 40);
});

test('expires the live retry cache without resubmitting reserved keys', async () => {
  const store = new Store(':memory:');
  const experiment = store.createExperiment({ ...baseline(store), splitB: 50, outcome: 'Resolved' });
  let calls = 0;
  const live = new Live(store, async () => { calls += 1; return answer; }, 20);
  try {
    live.setStatus(experiment.id, 'active');
    const input = { subjectId: 'subject', inputs: { message: 'value' } };
    await live.run(experiment.id, input, 'once');
    await delay(35);
    assert.throws(() => live.run(experiment.id, input, 'once'), (error: unknown) => error instanceof ApiError && error.code === 'replay_expired');
    assert.equal(calls, 1);
  } finally {
    await live.stop();
    store.db.close();
  }
});
