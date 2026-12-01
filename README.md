# Prompt Bench

Prompt Bench is a single-workspace app for versioning prompts, running offline A/B evaluations, and measuring live traffic splits. It runs on your machine and stores data in SQLite.

## Run locally

Requires Node.js 24 or newer and npm.

```bash
npm ci
npm run dev
```

Open [Prompt Bench](http://127.0.0.1:3173). The dev server reloads the browser interface after frontend changes. Restart it after backend changes. For a production build on your machine, run `npm run build` followed by `npm start`. Press Ctrl+C to stop the server.

The demo includes a prompt with two versions, a support dataset, a completed evaluation, and a live experiment with synthetic traffic. Demo generations are deterministic fixtures with simulated latency and token counts. To start with an empty workspace, set `SEED_DEMO=false` and use a new `DATABASE_PATH`.

Copy `.env.example` to `.env` to change the port or database path or configure providers. OpenAI generation uses the Responses API. Anthropic generation uses the Messages API. Set the respective API key and enter a supported model ID in the app. The optional `OPENAI_MODEL` and `ANTHROPIC_MODEL` variables prefill model IDs. Rubric judging requires a model with structured output support. Real generation and judging can incur provider charges. Provider keys stay on the server.

## Run an offline evaluation

1. Create a prompt with named placeholders such as `{{message}}`. Save a second version to compare, or restore an older template into a new version.
2. Create a dataset by editing cases in the app or importing a JSON file. Use the same variable names as the prompt. A dataset can contain up to 100 cases.
3. Start an evaluation with two versions of the same prompt, a dataset, and shared model settings. Enable a rubric judge if a provider is configured.
4. Open individual cases for outputs and check results. Use Blind review to save a preference or tie, or Export JSON to download the inputs, snapshots, results, and reviews.

Example dataset file:

```json
{
  "name": "Support checks",
  "description": "Common support cases",
  "cases": [
    {
      "name": "Refund request",
      "inputs": { "message": "How do I request a refund?" },
      "reference": "Open order history and choose Request refund.",
      "rules": [
        { "kind": "contains", "value": "request refund" },
        { "kind": "forbids", "value": "share your password" }
      ]
    }
  ]
}
```

Use `exact` for case-sensitive text equality with surrounding whitespace ignored, `contains` and `forbids` for case-insensitive substring checks, and `json` for any valid JSON value. JSON rules take no value. Reference answers are available to reviewers and the rubric judge. A rule pass rate counts evaluated checks on successful generations. Paired rule wins compare passed checks only when both generations succeed on a case with rules. Human preferences and judge scores are reported independently. Latency uses successful generations and p95 uses the nearest rank. Token totals cover responses with available usage.

An evaluation saves its dataset and prompt versions when queued. It preserves completed results on cancellation or interruption. To rerun, create another evaluation. Start a fresh run if you change any inputs or settings.

## Run a live experiment

Create a draft, adjust the split and outcome, then activate the experiment to lock its settings. Configure `LIVE_API_TOKEN` in `.env` with a random value of at least 32 characters and restart the server. For a local demo experiment, you can use **Send a demo request** in the UI without an API token.

Pass the same stable subject ID on each call from your application. Use a new idempotency key for each new generation and reuse the same key when retrying it. This example assumes the active experiment's prompt uses `{{message}}`.

```bash
export BASE_URL=http://127.0.0.1:3173
export EXPERIMENT_ID=demo-support-live
export REQUEST_KEY="$(node -e 'console.log(crypto.randomUUID())')"
read -rs -p 'Live API token: ' LIVE_API_TOKEN
export LIVE_API_TOKEN

curl -sS "$BASE_URL/api/v1/experiments/$EXPERIMENT_ID/generate" \
  -H "Authorization: Bearer $LIVE_API_TOKEN" \
  -H "Idempotency-Key: $REQUEST_KEY" \
  -H "Content-Type: application/json" \
  -d '{"subjectId":"customer-42","inputs":{"message":"How do I request a refund?"}}'
```

The response contains `requestId`, `variant`, `versionId`, and `output`. Use the request ID for feedback:

```bash
export REQUEST_ID=replace-with-request-id

curl -sS "$BASE_URL/api/v1/experiments/$EXPERIMENT_ID/outcomes" \
  -H "Authorization: Bearer $LIVE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"requestId\":\"$REQUEST_ID\",\"success\":true}"
```

One outcome is accepted per subject in an experiment. Feedback coverage is the share of successfully exposed subjects who reported an outcome. The outcome success rate uses only subjects with feedback. These comparisons are descriptive and show the underlying sample sizes. Pausing blocks new requests and keeps prior assignments. Ending blocks new requests and still accepts feedback for earlier successful requests.

Same-key requests with changed inputs return `409 idempotency_conflict`. Identical requests share the in-flight call and replay for five minutes after completion. After expiry or a process restart, the same key returns an error and never resubmits the provider call. A caller can explicitly start another call with a new key. The live API accepts up to eight concurrent new generations and returns `429` when its capacity is reached.

The server binds to loopback. Live inputs and outputs stay in process memory for the replay window. SQLite stores keyed subject and request fingerprints, variant assignments, usage and latency, status, and outcomes. Offline evaluations intentionally store their inputs and outputs so they can be reviewed. Real providers receive the prompts and inputs needed for generation, and the configured judge receives the case data and candidate outputs it scores. Keep the SQLite directory private and run a single workspace process per database.

## Checks

```bash
npm run typecheck
npm test
npm run build
```

The tests use the demo and mocked provider responses. To verify a real provider account, configure its key and model, then run a small evaluation in the app.
