import { Activity, ArrowRight, FlaskConical, GitCompareArrows, Layers3, Radio, Split, TestTubes } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { LiveDetail, Variant } from '../shared/domain.js';
import { evaluationMetrics, percent } from '../shared/metrics.js';
import { caseCount, date, ms, number, pct, useResource, type RunSummary } from './client.js';
import { CreateLink, Empty, LoadState, MoreLink, PageHeading, PanelHeader, ProviderLabel, RowLink, Status, VariantLabel } from './ui.js';

type OverviewData = {
  promptCount: number; runCount: number; activeCount: number; recent: RunSummary[];
  latest: (RunSummary & { metrics: ReturnType<typeof evaluationMetrics> }) | null;
  live: LiveDetail[];
};

function Measure({ variant, value, width }: { variant: Variant; value: string; width: number }) {
  return <div className="measure">
    <VariantLabel variant={variant} />
    <div className="measure-track" aria-hidden="true"><span className={`fill-${variant.toLowerCase()}`} style={{ width: `${width}%` }} /></div>
    <strong>{value}</strong>
  </div>;
}

function Difference({ a, b, unit }: { a: number | null; b: number | null; unit: string }) {
  if (a === null || b === null) return null;
  const delta = b - a;
  return <small className="measure-delta">B vs A {delta > 0 ? '+' : ''}{number(delta)} {unit}</small>;
}

function Evidence({ run }: { run: NonNullable<OverviewData['latest']> }) {
  const { metrics } = run;
  const qa = percent(metrics.rule.A.passed, metrics.rule.A.total);
  const qb = percent(metrics.rule.B.passed, metrics.rule.B.total);
  const maxLatency = Math.max(metrics.A.medianMs ?? 0, metrics.B.medianMs ?? 0, 1) * 1.08;
  return <section className="panel evidence" aria-label="Latest comparison">
    <PanelHeader title="Latest comparison" aside={<MoreLink to={`/evaluations/${run.id}`}>View results</MoreLink>} />
    <div className="evidence-title">
      <span className="evidence-icon"><GitCompareArrows size={22} /></span>
      <div><h3>{run.name}</h3><p>{run.datasetName} <span aria-hidden="true">·</span> {caseCount(run.caseCount)}</p></div>
      <ProviderLabel provider={run.model.provider} />
    </div>
    <div className="evidence-body">
      <div className="evidence-measure">
        <h4>Rule pass rate</h4>
        <Measure variant="A" value={pct(qa)} width={qa ?? 0} />
        <Measure variant="B" value={pct(qb)} width={qb ?? 0} />
        <Difference a={qa} b={qb} unit="pp" />
      </div>
      <div className="evidence-measure">
        <h4>Median latency</h4>
        <Measure variant="A" value={ms(metrics.A.medianMs)} width={(metrics.A.medianMs ?? 0) / maxLatency * 100} />
        <Measure variant="B" value={ms(metrics.B.medianMs)} width={(metrics.B.medianMs ?? 0) / maxLatency * 100} />
        <Difference a={metrics.A.medianMs} b={metrics.B.medianMs} unit="ms" />
      </div>
    </div>
    <div className="evidence-footer">
      <VariantLabel variant="A" version={run.versionA} />
      <VariantLabel variant="B" version={run.versionB} />
      <span>{run.done} generations · {date(run.createdAt)}</span>
    </div>
  </section>;
}

function LiveCard({ experiment }: { experiment: LiveDetail }) {
  const { A, B } = experiment.metrics;
  return <div className="live-overview">
    <div className="live-overview-heading"><h3>{experiment.name}</h3><Status value={experiment.status} /></div>
    <p>{number(A.assigned + B.assigned)} assigned subjects <span aria-hidden="true">·</span> {experiment.outcome}</p>
    <div className="traffic-bar" aria-hidden="true"><span className="fill-a" style={{ width: `${100 - experiment.splitB}%` }} /><span className="fill-b" style={{ width: `${experiment.splitB}%` }} /></div>
    <div className="traffic-labels">
      <span><VariantLabel variant="A" />{100 - experiment.splitB}%</span>
      <span><VariantLabel variant="B" />{experiment.splitB}%</span>
    </div>
    <div className="live-overview-footer">
      <ProviderLabel provider={experiment.model.provider} />
      <MoreLink to={`/live/${experiment.id}`}>View experiment</MoreLink>
    </div>
  </div>;
}

export function Overview() {
  const { data, error, refresh } = useResource<OverviewData>('/overview', 6000);
  return <>
    <PageHeading title="Experiment overview" description="Compare prompt versions before you ship. Measure what happens after." action={<CreateLink to="/evaluations/new">New evaluation</CreateLink>} />
    {!data ? <LoadState error={error} retry={refresh} /> : <>
      <div className="overview-stats">
        <div><span className="stat-icon"><Layers3 size={20} /></span><span>Saved prompts</span><strong>{number(data.promptCount)}</strong><MoreLink to="/prompts">Library</MoreLink></div>
        <div><span className="stat-icon"><TestTubes size={20} /></span><span>Offline evaluations</span><strong>{number(data.runCount)}</strong><MoreLink to="/evaluations">Runs</MoreLink></div>
        <div><span className="stat-icon online-icon"><Radio size={20} /></span><span>Live experiments</span><strong>{number(data.activeCount)}</strong><MoreLink to="/live">Traffic</MoreLink></div>
      </div>
      <div className="overview-grid">
        {data.latest ? <Evidence run={data.latest} /> : <section className="panel"><PanelHeader title="Latest comparison" /><Empty title="No completed evaluations" description="Create a prompt and dataset, then run both versions on the same cases." action={<CreateLink to="/prompts/new">New prompt</CreateLink>} /></section>}
        <section className="panel live-panel">
          <PanelHeader title="Live traffic" aside={<Activity size={19} className="live-signal" />} />
          {data.live.length ? data.live.map(experiment => <LiveCard key={experiment.id} experiment={experiment} />)
            : <Empty title="No active experiments" description="Start a traffic split when you are ready to collect live results." action={<MoreLink to="/live/new">New experiment</MoreLink>} />}
        </section>
      </div>
      <section className="panel recent-panel">
        <PanelHeader title="Recent evaluations" aside={<MoreLink to="/evaluations">All evaluations</MoreLink>} />
        {data.recent.length ? data.recent.map(run => <RowLink key={run.id} to={`/evaluations/${run.id}`} title={run.name}
          detail={`${run.datasetName} · v${run.versionA} / v${run.versionB} · ${date(run.createdAt)}`} icon={<FlaskConical size={19} />}
          end={<><ProviderLabel provider={run.model.provider} /><Status value={run.status} /></>} />)
          : <Empty title="No evaluations yet" description="Start an evaluation to compare outputs and collect results." />}
      </section>
      <div className="overview-callout"><Split size={20} /><span>Connect your application to split live requests between two prompt versions.</span><Link to="/setup#live-api">Live API guide <ArrowRight size={15} /></Link></div>
    </>}
  </>;
}
