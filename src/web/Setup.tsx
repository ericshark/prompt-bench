import { Cable, Cpu } from 'lucide-react';
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { providerNames } from '../shared/domain.js';
import { useResource, type Config } from './client.js';
import { LoadState, PageHeading, PanelHeader, Status } from './ui.js';

const example = [
  'export EXPERIMENT_ID="replace-with-experiment-id"',
  'export REQUEST_KEY="$(node -e \'console.log(crypto.randomUUID())\')"',
  'read -rs -p \'Live API token: \' LIVE_API_TOKEN',
  'export LIVE_API_TOKEN',
  '',
  'curl -sS "$BASE_URL/api/v1/experiments/$EXPERIMENT_ID/generate" \\',
  '  -H "Authorization: Bearer $LIVE_API_TOKEN" \\',
  '  -H "Idempotency-Key: $REQUEST_KEY" \\',
  '  -H "Content-Type: application/json" \\',
  '  -d \'{"subjectId":"customer-42","inputs":{"message":"How do I get a refund?"}}\'',
  '',
  '# Use requestId from the generation response.',
  'export REQUEST_ID="replace-with-request-id"',
  'curl -sS "$BASE_URL/api/v1/experiments/$EXPERIMENT_ID/outcomes" \\',
  '  -H "Authorization: Bearer $LIVE_API_TOKEN" \\',
  '  -H "Content-Type: application/json" \\',
  '  -d "{\\"requestId\\":\\"$REQUEST_ID\\",\\"success\\":true}"',
].join('\n');

export function Setup() {
  const { data, error, refresh } = useResource<Config>('/config');
  const { hash } = useLocation();
  useEffect(() => {
    if (data && hash === '#live-api') document.getElementById('live-api')?.scrollIntoView();
  }, [data, hash]);
  return <>
    <PageHeading title="Workspace setup" description="Connect model providers and call your live experiments." />
    {!data ? <LoadState error={error} retry={refresh} /> : <>
      <section className="panel integration-panel">
        <PanelHeader title="Model providers" description="Set API keys in .env and restart Prompt Bench. Pick the model ID when creating an experiment." aside={<Cpu size={21} />} />
        {data.providers.map(provider => <div className="provider-row" key={provider.provider}>
          <strong>{providerNames[provider.provider]}</strong>
          <code>{provider.provider === 'demo' ? 'Synthetic outputs and timings' : `${provider.provider.toUpperCase()}_API_KEY`}</code>
          <Status value={provider.available ? 'available' : 'disabled'} />
        </div>)}
      </section>
      <section className="panel integration-panel" id="live-api">
        <PanelHeader title="Live API" description="Activate a live experiment and use these endpoints from an application on the same machine." aside={<Cable size={21} />} />
        <div className="run-meta"><Status value={data.liveApiEnabled ? 'enabled' : 'disabled'} /></div>
        <p className="subtle">Set <code>LIVE_API_TOKEN</code> to a random value of at least 32 characters in <code>.env</code>, then restart. Set the same token in your calling application. Replace the example inputs with the variables your prompt requires.</p>
        <pre className="code-surface api-sample">{`export BASE_URL="${location.origin}"\n${example}`}</pre>
        <p className="subtle">Use the same subject ID across calls and a new idempotency key for each new generation. Identical retries replay for five minutes. Live transcripts expire from memory and are never written to the workspace database.</p>
      </section>
    </>}
  </>;
}
