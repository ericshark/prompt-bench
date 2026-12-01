import { timingSafeEqual } from 'node:crypto';
import type { ExperimentStatus, Generation, LiveInput, LiveResponse } from '../shared/domain.js';
import { ApiError, badRequest, renderPrompt } from './errors.js';
import type { Generate } from './providers.js';
import { type LiveRequest, Store } from './store.js';

const allowedTransitions: Record<ExperimentStatus, ExperimentStatus[]> = {
  draft: ['active'], active: ['paused', 'ended'], paused: ['active', 'ended'], ended: [],
};
const retryWindow = 5 * 60_000;
type CacheEntry = { promise: Promise<LiveResponse>; timer?: NodeJS.Timeout };

export function authenticate(token: string | undefined, authorization: string | undefined) {
  if (!token || token.length < 32) throw new ApiError(503, 'api_disabled', 'Set a live API token of at least 32 characters in the environment.');
  const supplied = Buffer.from(authorization?.startsWith('Bearer ') ? authorization.slice(7) : '');
  const expected = Buffer.from(token);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    throw new ApiError(401, 'unauthorized', 'A valid live API bearer token is required.');
  }
}

export class Live {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly controller = new AbortController();
  private inFlight = 0;

  constructor(private store: Store, private generate: Generate, private cacheMs = retryWindow) {}

  setStatus(id: string, status: ExperimentStatus) {
    return this.store.transaction(() => {
      const experiment = this.store.get('experiments', id);
      if (experiment.status === status) return experiment;
      if (!allowedTransitions[experiment.status].includes(status)) {
        throw new ApiError(409, 'invalid_transition', `A ${experiment.status} experiment cannot become ${status}.`);
      }
      return this.store.put('experiments', { ...experiment, status });
    });
  }

  run(experimentId: string, input: LiveInput, rawKey: string | undefined, demoOnly = false): Promise<LiveResponse> {
    if (!rawKey || rawKey.length > 200 || !/^[!-~]+$/.test(rawKey)) {
      throw badRequest('Supply an Idempotency-Key header with 1–200 printable characters and no spaces.');
    }
    const subject = this.store.hash(`subject:${experimentId}:${input.subjectId}`);
    const requestKey = this.store.hash(`request:${experimentId}:${rawKey}`);
    const fingerprint = this.store.hash(JSON.stringify([subject, Object.entries(input.inputs).sort(([a], [b]) => a.localeCompare(b, 'en'))]));

    const reservation = this.store.transaction(() => {
      const experiment = this.store.get('experiments', experimentId);
      if (demoOnly && experiment.model.provider !== 'demo') throw badRequest('The built-in test tool requires the Demo model.');
      const prior = this.store.liveRequest(experimentId, requestKey);
      if (prior) return { prior };
      if (experiment.status !== 'active') throw new ApiError(409, 'experiment_inactive', 'Activate this experiment before generating.');
      if (this.inFlight >= 8 || this.cache.size >= 1000) throw new ApiError(429, 'live_busy', 'The live API is busy. Try again shortly.');
      // A and B may introduce different variables. Validate both before recording an assignment.
      const rendered = {
        A: renderPrompt(experiment.versions.A.text, input.inputs),
        B: renderPrompt(experiment.versions.B.text, input.inputs),
      };
      const request = this.store.reserveLive(experiment, subject, requestKey, fingerprint);
      return { request, model: experiment.model, prompt: rendered[request.variant], version: experiment.versions[request.variant] };
    });

    if (reservation.prior) {
      const prior = reservation.prior;
      if (prior.fingerprint !== fingerprint) {
        throw new ApiError(409, 'idempotency_conflict', 'This key was already used with different inputs.');
      }
      const cached = this.cache.get(prior.id);
      if (cached) return cached.promise;
      if (prior.status === 'interrupted') {
        throw new ApiError(409, 'request_interrupted', 'The earlier request was interrupted. Use a new key for a new request.');
      }
      if (prior.status === 'pending') throw new ApiError(409, 'request_pending', 'This key is already in progress.');
      throw new ApiError(409, 'replay_expired', 'The replay window expired. Use a new key for a new request.');
    }

    const { request, model, prompt, version } = reservation;
    this.inFlight += 1;
    const promise = Promise.resolve()
      .then(() => this.generate(model, prompt, { signal: this.controller.signal }))
      .catch((): Generation => ({ status: 'error', latencyMs: null, inputTokens: null, outputTokens: null }))
      .then(result => this.complete(request, version.id, result))
      .finally(() => {
        this.inFlight -= 1;
        entry.timer = setTimeout(() => this.cache.delete(request.id), this.cacheMs).unref();
      });
    const entry: CacheEntry = { promise };
    this.cache.set(request.id, entry);
    return promise;
  }

  private complete(request: LiveRequest, versionId: string, result: Generation): LiveResponse {
    this.store.finishLive(request.id, result);
    if (result.status !== 'ok') {
      const code = result.status === 'error' ? 'provider_error' : result.status;
      throw new ApiError(502, code, result.error ?? 'The provider could not complete this request.');
    }
    return { requestId: request.id, variant: request.variant, versionId, output: result.output ?? '' };
  }

  async stop() {
    this.controller.abort();
    await Promise.allSettled([...this.cache.values()].map(entry => entry.promise));
    for (const entry of this.cache.values()) clearTimeout(entry.timer);
    this.cache.clear();
  }
}
