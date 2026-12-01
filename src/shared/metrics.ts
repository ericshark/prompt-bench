import { reviewOrder, variants } from './domain.js';
import type { Evaluation, Generation, GenerationMetrics } from './domain.js';

function median(sorted: number[]) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function generationMetrics(generations: (Pick<Generation, 'status' | 'latencyMs' | 'inputTokens' | 'outputTokens'> | null)[]): GenerationMetrics {
  const successful = generations.filter(item => item?.status === 'ok').length;
  const completed = generations.filter(item => item !== null);
  const latency = completed.flatMap(item => item.status === 'ok' && item.latencyMs !== null ? [item.latencyMs] : []).sort((a, b) => a - b);
  const usage = completed.filter(item => item.inputTokens !== null && item.outputTokens !== null);
  return {
    calls: generations.length,
    successful,
    errors: completed.length - successful,
    pending: generations.length - completed.length,
    medianMs: latency.length ? Math.round(median(latency)) : null,
    p95Ms: latency.length ? latency[Math.ceil(latency.length * 0.95) - 1] : null,
    inputTokens: usage.length ? usage.reduce((sum, item) => sum + (item.inputTokens ?? 0), 0) : null,
    outputTokens: usage.length ? usage.reduce((sum, item) => sum + (item.outputTokens ?? 0), 0) : null,
    usageSamples: usage.length,
  };
}

export function evaluationMetrics(evaluation: Evaluation) {
  const pairs = Object.values(evaluation.results);
  const rule = { A: { passed: 0, total: 0 }, B: { passed: 0, total: 0 } };
  const paired = { A: 0, B: 0, tie: 0 };
  const human = { A: 0, B: 0, tie: 0 };
  const judge = { A: { average: null as number | null, scored: 0, errors: 0 }, B: { average: null as number | null, scored: 0, errors: 0 } };
  for (const variant of variants) {
    const checks = pairs.flatMap(pair => pair[variant]?.checks ?? []);
    rule[variant] = { passed: checks.filter(Boolean).length, total: checks.length };
    const judgments = pairs.flatMap(pair => pair[variant]?.judge ? [pair[variant].judge] : []);
    const scores = judgments.flatMap(result => 'score' in result ? [result.score] : []);
    judge[variant] = {
      average: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
      scored: scores.length,
      errors: judgments.length - scores.length,
    };
  }
  for (const pair of pairs) {
    if (pair.A?.status !== 'ok' || pair.B?.status !== 'ok' || !pair.A.checks.length) continue;
    const a = pair.A.checks.filter(Boolean).length;
    const b = pair.B.checks.filter(Boolean).length;
    paired[a === b ? 'tie' : a > b ? 'A' : 'B'] += 1;
  }
  for (const [index, review] of Object.entries(evaluation.reviews)) {
    if (review.choice === 'skip') continue;
    const [left, right] = reviewOrder(Number(index));
    human[review.choice === 'tie' ? 'tie' : review.choice === 'left' ? left : right] += 1;
  }
  return {
    A: generationMetrics(pairs.flatMap(pair => pair.A ? [pair.A] : [])),
    B: generationMetrics(pairs.flatMap(pair => pair.B ? [pair.B] : [])),
    rule, paired, human, judge,
  };
}

export function percent(numerator: number, denominator: number) {
  return denominator ? (numerator / denominator) * 100 : null;
}
