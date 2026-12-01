import { randomUUID } from 'node:crypto';
import express from 'express';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z } from 'zod';
import {
  datasetSchema, evaluationSchema, experimentSchema, liveInputSchema, liveOutcomeSchema, promptSchema, reviewSchema, versionSchema,
} from '../shared/domain.js';
import { evaluationMetrics } from '../shared/metrics.js';
import { ApiError, badRequest } from './errors.js';
import { Evaluations, evaluationSummary } from './evaluations.js';
import { authenticate, Live } from './live.js';
import { type Generate, makeGenerator, providerOptions } from './providers.js';
import { seed } from './seed.js';
import { Store } from './store.js';

type AppOptions = { path: string; env?: NodeJS.ProcessEnv; generate?: Generate; enableSeed?: boolean; enforceLoopback?: boolean };

export async function createApp(options: AppOptions) {
  const env = options.env ?? process.env;
  const store = new Store(options.path);
  try {
    store.recoverInterrupted();
    if (options.enableSeed ?? env.SEED_DEMO !== 'false') await seed(store);
  } catch (error) {
    store.db.close();
    throw error;
  }
  const generate = options.generate ?? makeGenerator(env);
  const evaluations = new Evaluations(store, generate);
  const live = new Live(store, generate);
  const providers = providerOptions(env);
  const app = express();
  app.disable('x-powered-by');

  if (options.enforceLoopback !== false) {
    app.use((request, response, next) => {
      const host = request.get('host') ?? '';
      if (!/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(host)) {
        response.status(403).json({ code: 'forbidden_host', message: 'Open the workspace on localhost.' });
        return;
      }
      const origin = request.get('origin');
      if (origin && origin !== `http://${host}`) {
        response.status(403).json({ code: 'forbidden_origin', message: 'Use the workspace origin to access the local API.' });
        return;
      }
      next();
    });
  }
  app.use('/api', (_request, response, next) => {
    response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    next();
  });
  app.use('/api/v1', (_request, _response, next) => {
    authenticate(env.LIVE_API_TOKEN, _request.get('authorization'));
    next();
  });
  app.use('/api', express.json({ limit: '12mb' }));

  const providerReady = (provider: string) => {
    if (!providers.some(item => item.provider === provider && item.available)) {
      throw badRequest('Set the provider API key and restart the app before using this model.');
    }
  };

  app.get('/api/config', (_request, response) => {
    response.json({ providers, liveApiEnabled: (env.LIVE_API_TOKEN?.length ?? 0) >= 32 });
  });
  app.get('/api/overview', (_request, response) => {
    const runs = store.list('evaluations');
    const latest = runs.find(item => item.status === 'completed');
    const experiments = store.list('experiments');
    response.json({
      promptCount: store.list('prompts').length,
      runCount: runs.length,
      activeCount: experiments.filter(item => item.status === 'active').length,
      recent: runs.slice(0, 5).map(evaluationSummary),
      latest: latest ? { ...evaluationSummary(latest), metrics: evaluationMetrics(latest) } : null,
      live: experiments.filter(item => item.status === 'active').slice(0, 4).map(item => store.liveDetail(item)),
    });
  });

  app.get('/api/prompts', (_request, response) => response.json(store.list('prompts')));
  app.get('/api/prompts/:id', (request, response) => response.json(store.get('prompts', request.params.id)));
  app.post('/api/prompts', (request, response) => response.status(201).json(store.createPrompt(promptSchema.parse(request.body))));
  app.post('/api/prompts/:id/versions', (request, response) => {
    response.status(201).json(store.addVersion(request.params.id, versionSchema.parse(request.body)));
  });

  app.get('/api/datasets', (_request, response) => response.json(store.list('datasets')));
  app.get('/api/datasets/:id', (request, response) => response.json(store.get('datasets', request.params.id)));
  app.post('/api/datasets', (request, response) => response.status(201).json(store.saveDataset(datasetSchema.parse(request.body))));
  app.put('/api/datasets/:id', (request, response) => response.json(store.saveDataset(datasetSchema.parse(request.body), request.params.id)));

  app.get('/api/evaluations', (_request, response) => response.json(store.list('evaluations').map(evaluationSummary)));
  app.get('/api/evaluations/:id', (request, response) => response.json(store.get('evaluations', request.params.id)));
  app.post('/api/evaluations', (request, response) => {
    const data = evaluationSchema.parse(request.body);
    providerReady(data.model.provider);
    if (data.judge) providerReady(data.judge.provider);
    response.status(202).json(evaluations.start(data));
  });
  app.post('/api/evaluations/:id/cancel', (request, response) => response.json(evaluations.cancel(request.params.id)));
  app.put('/api/evaluations/:id/reviews/:index', (request, response) => {
    const index = z.coerce.number().int().min(0).max(99).parse(request.params.index);
    response.json(evaluations.review(request.params.id, index, reviewSchema.parse(request.body)));
  });

  app.get('/api/experiments', (_request, response) => response.json(store.list('experiments').map(item => store.liveDetail(item))));
  app.get('/api/experiments/:id', (request, response) => response.json(store.liveDetail(store.get('experiments', request.params.id))));
  app.post('/api/experiments', (request, response) => {
    const data = experimentSchema.parse(request.body);
    providerReady(data.model.provider);
    response.status(201).json(store.liveDetail(store.createExperiment(data)));
  });
  app.put('/api/experiments/:id', (request, response) => {
    const data = experimentSchema.parse(request.body);
    providerReady(data.model.provider);
    response.json(store.liveDetail(store.updateExperiment(request.params.id, data)));
  });
  app.put('/api/experiments/:id/status', (request, response) => {
    const { status } = z.object({ status: z.enum(['active', 'paused', 'ended']) }).parse(request.body);
    if (status === 'active') providerReady(store.get('experiments', request.params.id).model.provider);
    response.json(store.liveDetail(live.setStatus(request.params.id, status)));
  });

  const submitOutcome: RequestHandler<{ id: string }> = (request, response) => {
    const data = liveOutcomeSchema.parse(request.body);
    response.json(store.outcome(request.params.id, data.requestId, data.success));
  };
  app.post('/api/experiments/:id/demo/generate', async (request, response) => {
    const input = liveInputSchema.parse(request.body);
    response.json(await live.run(request.params.id, input, randomUUID(), true));
  });
  app.post('/api/experiments/:id/demo/outcomes', (request, response, next) => {
    if (store.get('experiments', request.params.id).model.provider !== 'demo') throw badRequest('Use the authenticated API to send real outcomes.');
    return submitOutcome(request, response, next);
  });
  app.post('/api/v1/experiments/:id/generate', async (request, response) => {
    const input = liveInputSchema.parse(request.body);
    response.json(await live.run(request.params.id, input, request.get('idempotency-key')));
  });
  app.post('/api/v1/experiments/:id/outcomes', submitOutcome);

  app.use('/api', (_request, _response, next) => next(new ApiError(404, 'not_found', 'This API endpoint could not be found.')));
  const errors: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof ApiError) {
      response.status(error.status).json({ code: error.code, message: error.message });
    } else if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      const field = issue.path.join('.');
      response.status(400).json({ code: 'invalid_input', message: field ? `${field}: ${issue.message}` : issue.message });
    } else if (error?.type === 'entity.too.large' || error?.type === 'entity.parse.failed') {
      response.status(error.type === 'entity.too.large' ? 413 : 400).json({ code: 'invalid_body', message: 'Send a valid JSON body within the size limit.' });
    } else {
      console.error('An unexpected API error occurred.');
      response.status(500).json({ code: 'internal_error', message: 'The workspace could not complete the request.' });
    }
  };
  app.use(errors);
  return {
    app,
    store,
    async close() {
      await Promise.all([evaluations.stop(), live.stop()]);
      store.db.close();
    },
  };
}
