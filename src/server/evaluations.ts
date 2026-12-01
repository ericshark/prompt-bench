import { randomUUID } from 'node:crypto';
import type { CaseResult, Evaluation, EvaluationInput, Review } from '../shared/domain.js';
import { scoreRules } from '../shared/domain.js';
import { ApiError, badRequest, renderPrompt } from './errors.js';
import { judgeOutputFor, type Generate } from './providers.js';
import { now, Store } from './store.js';

export class Evaluations {
  private queue: string[] = [];
  private current?: { id: string; controller: AbortController };
  private closing = false;
  private drain?: Promise<void>;

  constructor(private store: Store, private generate: Generate) {}

  start(input: EvaluationInput) {
    const comparison = this.store.comparison(input);
    const dataset = this.store.get('datasets', input.datasetId);
    if (!dataset.cases.length) throw badRequest('Add at least one test case to this dataset.');
    for (const example of dataset.cases) {
      for (const version of Object.values(comparison.versions)) {
        try {
          renderPrompt(version.text, example.inputs);
        } catch (error) {
          if (error instanceof ApiError) throw badRequest(`${example.name}, v${version.number}: ${error.message}`);
          throw error;
        }
      }
    }

    const evaluation = this.store.put('evaluations', {
      ...comparison, id: randomUUID(), dataset, status: 'queued', judge: input.judge, createdAt: now(), results: {}, reviews: {},
    });
    this.queue.push(evaluation.id);
    if (!this.drain) {
      this.drain = Promise.resolve().then(() => this.processQueue()).finally(() => { this.drain = undefined; });
    }
    return evaluation;
  }

  cancel(id: string) {
    const evaluation = this.store.get('evaluations', id);
    if (evaluation.status === 'queued' || evaluation.status === 'running') {
      this.current?.id === id && this.current.controller.abort();
      this.queue = this.queue.filter(queued => queued !== id);
      return this.store.put('evaluations', { ...evaluation, status: 'cancelled', finishedAt: now() });
    }
    return evaluation;
  }

  review(id: string, index: number, review: Review) {
    const evaluation = this.store.get('evaluations', id);
    const pair = evaluation.results[index];
    if (pair?.A?.status !== 'ok' || pair?.B?.status !== 'ok') throw badRequest('Review requires two successful outputs.');
    return this.store.put('evaluations', { ...evaluation, reviews: { ...evaluation.reviews, [index]: review } });
  }

  async stop() {
    this.closing = true;
    this.current?.controller.abort();
    await this.drain;
  }

  private async processQueue() {
    while (this.queue.length && !this.closing) {
      const id = this.queue.shift()!;
      const controller = new AbortController();
      this.current = { id, controller };
      try {
        await this.process(id, controller.signal);
      } catch {
        const evaluation = this.store.get('evaluations', id);
        if (evaluation.status === 'running') this.store.put('evaluations', { ...evaluation, status: 'interrupted', finishedAt: now() });
      } finally {
        this.current = undefined;
      }
    }
  }

  private async process(id: string, signal: AbortSignal) {
    const evaluation = this.store.put('evaluations', { ...this.store.get('evaluations', id), status: 'running' });
    for (const [index, example] of evaluation.dataset.cases.entries()) {
      const order = index % 2 === 0 ? ['A', 'B'] as const : ['B', 'A'] as const;
      for (const variant of order) {
        if (signal.aborted) return;
        const prompt = renderPrompt(evaluation.versions[variant].text, example.inputs);
        const generation = await this.generate(evaluation.model, prompt, { signal });
        if (signal.aborted) return;
        const output = generation.output ?? '';
        const result: CaseResult = { ...generation, checks: generation.status === 'ok' ? scoreRules(output, example.rules) : [] };
        this.saveResult(id, index, variant, result);
      }
      if (evaluation.judge) {
        for (const variant of order) {
          const result = this.store.get('evaluations', id).results[index]?.[variant];
          if (signal.aborted) return;
          if (result?.status !== 'ok') continue;
          const judge = await judgeOutputFor(this.generate, evaluation.judge, example, result.output ?? '', signal);
          if (signal.aborted) return;
          this.saveResult(id, index, variant, { ...result, judge });
        }
      }
    }
    this.store.put('evaluations', { ...this.store.get('evaluations', id), status: 'completed', finishedAt: now() });
  }

  private saveResult(id: string, index: number, variant: 'A' | 'B', result: CaseResult) {
    const latest = this.store.get('evaluations', id);
    latest.results[index] = { ...latest.results[index], [variant]: result };
    this.store.put('evaluations', latest);
  }
}

export function evaluationSummary(evaluation: Evaluation) {
  const { id, name, promptName, status, model, dataset, versions, createdAt, finishedAt, results } = evaluation;
  return {
    id, name, promptName, status, model, datasetName: dataset.name, caseCount: dataset.cases.length,
    versionA: versions.A.number, versionB: versions.B.number, createdAt, finishedAt,
    done: Object.values(results).reduce((count, pair) => count + Number(!!pair.A) + Number(!!pair.B), 0),
  };
}
