import { Activity, Radio } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { variableNames, type ExperimentStatus, type LiveDetail, type LiveResponse, type Variant } from '../shared/domain.js';
import { percent } from '../shared/metrics.js';
import { api, date, ms, number, parseJson, pct, useResource, type Config } from './client.js';
import { MetricsTable } from './Evaluation.js';
import { CreateLink, Empty, Field, Form, InlineError, LoadState, PageHeading, PanelHeader, ProviderLabel, RowLink, Status, text, useAction, VariantLabel } from './ui.js';

export function LiveList() {
  const { data, error, refresh } = useResource<LiveDetail[]>('/experiments', 5000);
  return <>
    <PageHeading title="Live experiments" description="Split traffic between prompt versions and track outcomes by subject." action={<CreateLink to="/live/new">New experiment</CreateLink>} />
    {!data ? <LoadState error={error} retry={refresh} /> : <section className="panel list-panel">
      {data.length ? data.map(experiment => <RowLink key={experiment.id} to={`/live/${experiment.id}`} title={experiment.name}
        detail={`${100 - experiment.splitB}/${experiment.splitB} split · ${experiment.outcome} · ${date(experiment.createdAt)}`} icon={<Radio size={20} />}
        end={<><ProviderLabel provider={experiment.model.provider} /><Status value={experiment.status} /></>} />)
        : <Empty title="No live experiments yet" description="Create a split and connect a calling application to the live API." />}
    </section>}
  </>;
}

export function LivePage() {
  const { id } = useParams();
  const path = `/experiments/${id}`;
  const { data, error, refresh } = useResource<LiveDetail>(path, 3500);
  const { data: config } = useResource<Config>('/config');
  const action = useAction();
  const [ending, setEnding] = useState(false);
  if (!data) return <LoadState error={error} retry={refresh} />;
  function change(status: ExperimentStatus) {
    void action.run(async () => {
      await api(`${path}/status`, { method: 'PUT', body: { status } });
      setEnding(false);
      refresh();
    });
  }
  const { A, B } = data.metrics;
  const rate = (variant: Variant) => {
    const { success, feedback } = data.metrics[variant];
    return feedback ? `${pct(percent(success, feedback))} (${success}/${feedback})` : '–';
  };
  return <>
    <PageHeading title={data.name} description={`${data.promptName} · Outcome: ${data.outcome}`} back={{ to: '/live', label: 'Live experiments' }}
      action={<div className="button-group">
        {data.status === 'draft' && <>
          <Link className="button" to={`/live/${data.id}/edit`}>Edit draft</Link>
          <button className="button primary" disabled={action.pending} onClick={() => change('active')}>Activate experiment</button>
        </>}
        {data.status === 'paused' && <button className="button primary" disabled={action.pending} onClick={() => change('active')}>Resume experiment</button>}
        {data.status === 'active' && <button className="button" disabled={action.pending} onClick={() => change('paused')}>Pause experiment</button>}
        {(data.status === 'active' || data.status === 'paused') && <button className="button danger" onClick={() => setEnding(true)}>End experiment</button>}
      </div>} />
    {ending && <div className="confirmation" role="group" aria-label="End experiment confirmation">
      <p>Ending the experiment stops new generations. You can still record feedback for completed requests.</p>
      <button className="button danger" disabled={action.pending} onClick={() => change('ended')}>Confirm end</button>
      <button className="button" onClick={() => setEnding(false)}>Keep experiment</button>
    </div>}
    {action.error && <InlineError>{action.error}</InlineError>}
    <div className="run-meta"><Status value={data.status} /><ProviderLabel provider={data.model.provider} /><code>{data.model.model}</code>{data.demo && <span>Includes synthetic traffic</span>}</div>
    <section className="panel metrics-panel">
      <PanelHeader title="Live performance" description="Success rate uses subjects with feedback. Coverage uses subjects with a successful response." aside={<Activity size={21} className="live-signal" />} />
      <MetricsTable versionA={data.versions.A.number} versionB={data.versions.B.number} rows={[
        ['Configured split', `${100 - data.splitB}%`, `${data.splitB}%`],
        ['Assigned subjects', A.assigned, B.assigned],
        ['Exposed subjects', A.exposed, B.exposed],
        ['Subjects with feedback', A.feedback, B.feedback],
        ['Feedback coverage', pct(percent(A.feedback, A.exposed)), pct(percent(B.feedback, B.exposed))],
        ['Outcome success rate', rate('A'), rate('B')],
        ['Generation requests', A.calls, B.calls],
        ['Generation errors', A.errors, B.errors],
        ['Requests in progress', A.pending, B.pending],
        ['Median latency', ms(A.medianMs), ms(B.medianMs)],
        ['p95 latency', ms(A.p95Ms), ms(B.p95Ms)],
        ['Input tokens', number(A.inputTokens), number(B.inputTokens)],
        ['Output tokens', number(A.outputTokens), number(B.outputTokens)],
        ['Requests with token counts', A.usageSamples, B.usageSamples],
      ]} />
    </section>
    <section className="panel integration-panel">
      <PanelHeader title="Connect an application" description={config?.liveApiEnabled ? 'The live API is enabled on this workspace.' : 'Set LIVE_API_TOKEN and restart the workspace to enable the live API.'}
        aside={<Link className="button" to="/setup#live-api">API guide</Link>} />
      <pre className="code-surface">{`POST /api/v1/experiments/${data.id}/generate\nPOST /api/v1/experiments/${data.id}/outcomes`}</pre>
    </section>
    {data.model.provider === 'demo' && data.status === 'active' && <DemoRequest key={data.id} experiment={data} refresh={refresh} />}
  </>;
}

function DemoRequest({ experiment, refresh }: { experiment: LiveDetail; refresh: () => void }) {
  const [response, setResponse] = useState<LiveResponse>();
  const [recorded, setRecorded] = useState<boolean>();
  const [subject, setSubject] = useState(() => `demo-${crypto.randomUUID().slice(0, 8)}`);
  const action = useAction();
  const path = `/experiments/${experiment.id}/demo`;
  const variables = [...new Set(Object.values(experiment.versions).flatMap(version => variableNames(version.text)))];
  const inputs = Object.fromEntries(variables.map(variable => [variable, variable === 'message' ? 'How do I request a refund?' : 'Example input']));
  function outcome(success: boolean) {
    if (!response) return;
    const requestId = response.requestId;
    void action.run(async () => {
      await api(`${path}/outcomes`, { method: 'POST', body: { requestId, success } });
      setRecorded(success);
      refresh();
    });
  }
  return <section className="panel integration-panel">
    <PanelHeader title="Send a demo request" description="Generate a synthetic response and record feedback through the live experiment." />
    <Form label="Generate response" onSubmit={async data => {
      const result = await api<LiveResponse>(`${path}/generate`, {
        method: 'POST', body: { subjectId: subject, inputs: parseJson(text(data, 'inputs')) },
      });
      setResponse(result); setRecorded(undefined); refresh();
    }}>
      <Field label="Subject ID"><input value={subject} required maxLength={200} onChange={event => setSubject(event.target.value)} /></Field>
      <Field label="Input variables (JSON)"><textarea className="code-input" rows={4} name="inputs" defaultValue={JSON.stringify(inputs, null, 2)} required /></Field>
    </Form>
    {response && <div className="demo-response">
      <div className="run-meta"><VariantLabel variant={response.variant} /><code>{response.requestId}</code></div>
      <pre className="output">{response.output}</pre>
      {action.error && <InlineError>{action.error}</InlineError>}
      {recorded === undefined
        ? <div className="button-group"><button className="button primary" disabled={action.pending} onClick={() => outcome(true)}>Record success</button>
          <button className="button" disabled={action.pending} onClick={() => outcome(false)}>Record failure</button></div>
        : <p role="status">Recorded {recorded ? 'success' : 'failure'}.</p>}
    </div>}
  </section>;
}
