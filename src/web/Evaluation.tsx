import { Check, ChevronDown, Download, FlaskConical, Minus, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { reviewOrder, ruleNames, variants, type Case, type CaseResult, type Evaluation, type Review, type Variant } from '../shared/domain.js';
import { evaluationMetrics, percent } from '../shared/metrics.js';
import { api, caseCount, date, download, ms, number, pct, type RunSummary, useResource } from './client.js';
import { CreateLink, Empty, Field, Form, InlineError, LoadState, PageHeading, PanelHeader, ProviderLabel, RowLink, Status, text, useAction, VariantLabel } from './ui.js';

export function EvaluationList() {
  const { data, error, refresh } = useResource<RunSummary[]>('/evaluations', 4000);
  return <>
    <PageHeading title="Offline evaluations" description="Compare two prompt versions on the same saved cases." action={<CreateLink to="/evaluations/new">New evaluation</CreateLink>} />
    {!data ? <LoadState error={error} retry={refresh} /> : <section className="panel list-panel">
      {data.length ? data.map(run => <RowLink key={run.id} to={`/evaluations/${run.id}`} title={run.name} icon={<FlaskConical size={19} />}
        detail={`${run.datasetName} · ${caseCount(run.caseCount)} · ${date(run.createdAt)}`} end={<><ProviderLabel provider={run.model.provider} /><Status value={run.status} /></>} />)
        : <Empty title="No evaluations yet" description="Create an evaluation to compare outputs, safety checks, and model performance." />}
    </section>}
  </>;
}

export function EvaluationPage() {
  const { id } = useParams();
  const path = `/evaluations/${id}`;
  const { data, error, refresh } = useResource<Evaluation>(path, 1600);
  const action = useAction();
  const [mode, setMode] = useState<'results' | 'review'>('results');
  if (!data) return <LoadState error={error} retry={refresh} />;
  const ongoing = data.status === 'running' || data.status === 'queued';
  const metrics = evaluationMetrics(data);
  const done = metrics.A.calls + metrics.B.calls;
  const expected = data.dataset.cases.length * 2;
  const score = (variant: Variant) => {
    const { passed, total } = metrics.rule[variant];
    return total ? `${pct(percent(passed, total))} (${passed}/${total})` : '–';
  };
  const judge = (variant: Variant) => {
    const item = metrics.judge[variant];
    return item.scored ? `${number(item.average)} / 5 (${item.scored} scored)` : '–';
  };
  return <>
    <PageHeading title={data.name} description={`${data.promptName} · ${data.dataset.name} · ${caseCount(data.dataset.cases.length)}`}
      back={{ to: '/evaluations', label: 'Offline evaluations' }} action={<div className="button-group">
        {ongoing && <button className="button danger" disabled={action.pending} onClick={() => void action.run(async () => {
          await api(`${path}/cancel`, { method: 'POST' }); refresh();
        })}>Cancel run</button>}
        <button className="button" onClick={() => download(data.name, data)}><Download size={17} />Export JSON</button>
      </div>} />
    {action.error && <InlineError>{action.error}</InlineError>}
    <div className="run-meta"><Status value={data.status} /><ProviderLabel provider={data.model.provider} /><code>{data.model.model}</code><span>{done} of {expected} generations</span></div>
    {ongoing && <progress className="run-progress" value={done} max={expected} aria-label="Evaluation progress" />}
    <div className="tabs" aria-label="Evaluation view">
      <button className={mode === 'results' ? 'selected' : ''} aria-pressed={mode === 'results'} onClick={() => setMode('results')}>Results</button>
      <button className={mode === 'review' ? 'selected' : ''} aria-pressed={mode === 'review'} onClick={() => setMode('review')}>Blind review</button>
    </div>
    {mode === 'results' ? <>
      <section className="panel metrics-panel">
        <PanelHeader title="Version comparison" description="Latency uses successful responses. Token totals use available provider usage." />
        <MetricsTable versionA={data.versions.A.number} versionB={data.versions.B.number} rows={[
          ['Rule pass rate', score('A'), score('B')],
          ['Paired rule wins', metrics.paired.A, metrics.paired.B],
          ['Successful generations', metrics.A.successful, metrics.B.successful],
          ['Generation errors', metrics.A.errors, metrics.B.errors],
          ['Median latency', ms(metrics.A.medianMs), ms(metrics.B.medianMs)],
          ['p95 latency', ms(metrics.A.p95Ms), ms(metrics.B.p95Ms)],
          ['Input tokens', number(metrics.A.inputTokens), number(metrics.B.inputTokens)],
          ['Output tokens', number(metrics.A.outputTokens), number(metrics.B.outputTokens)],
          ['Requests with token counts', metrics.A.usageSamples, metrics.B.usageSamples],
          ['Human preferences', metrics.human.A, metrics.human.B],
          ...(data.judge ? [['AI judge score', judge('A'), judge('B')], ['Judge errors', metrics.judge.A.errors, metrics.judge.B.errors]] as MetricRow[] : []),
        ]} />
        <div className="metrics-note">{metrics.paired.tie} paired rule ties <span aria-hidden="true">·</span> {metrics.human.tie} human review ties</div>
      </section>
      <section className="panel case-panel">
        <PanelHeader title="Case results" description="Expand a case to inspect the inputs, outputs, and checks." />
        {data.dataset.cases.map((example, index) => <details className="case-result" key={index}>
          <summary>
            <span className="case-index">{String(index + 1).padStart(2, '0')}</span><strong>{example.name}</strong>
            <span className="case-indicators">{variants.map(variant => {
              const result = data.results[index]?.[variant];
              const value = result?.status === 'ok' && result.checks.length ? `${result.checks.filter(Boolean).length}/${result.checks.length}` : result?.status ?? '–';
              return <span key={variant}><VariantLabel variant={variant} />{value}</span>;
            })}</span><ChevronDown size={16} />
          </summary>
          <div className="case-body">
            <CaseInput example={example} />
            <div className="output-grid">
              {variants.map(variant => <div key={variant}>
                <h3><VariantLabel variant={variant} version={data.versions[variant].number} /></h3>
                <Result result={data.results[index]?.[variant]} example={example} />
              </div>)}
            </div>
          </div>
        </details>)}
      </section>
    </> : <section className="panel case-panel">
      <PanelHeader title="Blind review" description="Review the responses on their own merits. Version labels stay hidden in this view." />
      {data.dataset.cases.some((_example, index) => variants.every(variant => data.results[index]?.[variant]?.status === 'ok'))
        ? data.dataset.cases.map((example, index) => {
          const pair = data.results[index];
          return pair?.A?.status === 'ok' && pair.B?.status === 'ok' ? <BlindCase key={index} example={example} index={index}
            pair={{ A: pair.A, B: pair.B }} review={data.reviews[index]} save={async review => {
              await api(`${path}/reviews/${index}`, { method: 'PUT', body: review }); refresh();
            }} /> : null;
        }) : <Empty title="No pairs ready for review" description="A successful response from each variant is needed for blind review." />}
    </section>}
  </>;
}

type MetricRow = [string, string | number, string | number];
export function MetricsTable({ rows, versionA, versionB }: { rows: MetricRow[]; versionA: number; versionB: number }) {
  return <table className="metrics-table">
    <thead><tr><th scope="col">Metric</th><th scope="col"><VariantLabel variant="A" version={versionA} /></th><th scope="col"><VariantLabel variant="B" version={versionB} /></th></tr></thead>
    <tbody>{rows.map(([label, a, b]) => <tr key={label}><th scope="row">{label}</th><td>{a}</td><td>{b}</td></tr>)}</tbody>
  </table>;
}

function CaseInput({ example }: { example: Case }) {
  return <div className="case-input">
    <dl>{Object.entries(example.inputs).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value || 'Empty string'}</dd></div>)}</dl>
    {example.reference && <p><strong>Reference answer</strong> {example.reference}</p>}
  </div>;
}

function Result({ result, example }: { result?: CaseResult; example: Case }) {
  if (!result) return <p className="output">No result recorded.</p>;
  return <>
    <div className="result-meta"><Status value={result.status} /><span>{ms(result.latencyMs)}</span>
      {result.inputTokens !== null && result.outputTokens !== null && <span>{result.inputTokens} in / {result.outputTokens} out</span>}</div>
    {result.output && <pre className="output">{result.output}</pre>}
    {result.error && <p className="output">{result.error}</p>}
    {example.rules.length > 0 && <ul className="check-list">{example.rules.map((rule, index) => {
      const passed = result.checks[index];
      return <li key={index}><span className={passed === undefined ? '' : passed ? 'check-pass' : 'check-fail'}>
        {passed === undefined ? <Minus size={15} /> : passed ? <Check size={15} /> : <X size={15} />}
        {passed === undefined ? 'Skipped' : passed ? 'Pass' : 'Fail'}</span>
        <span>{ruleNames[rule.kind]}{'value' in rule ? ` · ${rule.value}` : ''}</span>
      </li>;
    })}</ul>}
    {result.judge && <div className="judge-result">{'error' in result.judge
      ? <span>{result.judge.error}</span>
      : <><strong>AI judge · {result.judge.score}/5</strong><p>{result.judge.rationale}</p></>}</div>}
  </>;
}

function BlindCase({ example, index, pair, review, save }: {
  example: Case; index: number; pair: Record<Variant, CaseResult>; review?: Review; save: (review: Review) => Promise<void>;
}) {
  const [left, right] = reviewOrder(index);
  return <details className="case-result">
    <summary><strong>{example.name}</strong><span className="quiet-label">{review ? 'Reviewed' : 'Awaiting review'}</span><ChevronDown size={16} /></summary>
    <div className="case-body">
      <CaseInput example={example} />
      <div className="output-grid">
        <div><h3>Response 1</h3><pre className="output">{pair[left].output}</pre></div>
        <div><h3>Response 2</h3><pre className="output">{pair[right].output}</pre></div>
      </div>
      <Form label={review ? 'Update review' : 'Save review'} onSubmit={async data => {
        await save({ choice: text(data, 'choice') as Review['choice'], note: text(data, 'note') });
      }}>
        <Field label="Preference"><select name="choice" defaultValue={review?.choice ?? 'tie'}>
          <option value="left">Response 1</option><option value="right">Response 2</option><option value="tie">Tie</option><option value="skip">Skip</option>
        </select></Field>
        <Field label="Note"><textarea name="note" rows={2} maxLength={2000} defaultValue={review?.note} /></Field>
      </Form>
    </div>
  </details>;
}
