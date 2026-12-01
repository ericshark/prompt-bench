import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { providerNames, type Dataset, type Evaluation, type LiveDetail, type Model, type Prompt, type Provider, type ProviderOption } from '../shared/domain.js';
import { api, caseCount, useResource, type Config } from './client.js';
import { Empty, Field, Form, LoadState, PageHeading, text, VariantLabel } from './ui.js';

export function NewComparison({ live = false, edit = false }: { live?: boolean; edit?: boolean }) {
  const { id } = useParams();
  const prompts = useResource<Prompt[]>('/prompts');
  const datasets = useResource<Dataset[]>(live ? undefined : '/datasets');
  const draft = useResource<LiveDetail>(edit ? `/experiments/${id}` : undefined);
  const config = useResource<Config>('/config');
  const [params] = useSearchParams();
  const title = edit ? 'Edit live experiment' : live ? 'New live experiment' : 'New evaluation';
  return <>
    <PageHeading title={title} description={live ? 'Assign live requests to a saved prompt version and track one outcome per subject.' : 'Run the same cases and model settings against two versions of a prompt.'}
      back={edit ? { to: `/live/${id}`, label: 'Experiment' } : live ? { to: '/live', label: 'Live experiments' } : { to: '/evaluations', label: 'Evaluations' }} />
    {(!prompts.data || !config.data || (!live && !datasets.data) || (edit && !draft.data)) ?
      <LoadState error={prompts.error ?? config.error ?? datasets.error ?? draft.error}
        retry={() => { prompts.refresh(); config.refresh(); datasets.refresh(); draft.refresh(); }} />
      : draft.data && draft.data.status !== 'draft' ? <section className="panel"><Empty title="Experiment settings are locked"
        description="Experiment settings are frozen at activation." action={<Link className="button" to={`/live/${id}`}>View experiment</Link>} /></section>
      : <ComparisonFields live={live} prompts={prompts.data.filter(prompt => prompt.versions.length > 1)} datasets={datasets.data?.filter(dataset => dataset.cases.length) ?? []}
        config={config.data} initialPrompt={params.get('prompt')} draft={draft.data} />}
  </>;
}

function ComparisonFields({ live, prompts, datasets, config, initialPrompt, draft }: {
  live: boolean; prompts: Prompt[]; datasets: Dataset[]; config: Config; initialPrompt: string | null; draft?: LiveDetail;
}) {
  const navigate = useNavigate();
  const [promptId, setPrompt] = useState(draft?.versions.A.promptId ?? initialPrompt ?? prompts[0]?.id);
  const [judge, setJudge] = useState(false);
  const [splitB, setSplit] = useState(draft?.splitB ?? 50);
  const prompt = prompts.find(item => item.id === promptId) ?? prompts[0];
  const judgeOptions = config.providers.filter(item => item.provider !== 'demo' && item.available);
  if (!prompt) return <section className="panel"><Empty title="Two versions are required"
    description="Save two versions of one prompt before starting a comparison." action={<Link className="button primary" to="/prompts">Open prompt library</Link>} /></section>;
  if (!live && !datasets.length) return <section className="panel"><Empty title="Add a test dataset"
    description="Save at least one case so both prompt versions have an input to run." action={<Link className="button primary" to="/datasets/new">New dataset</Link>} /></section>;
  const draftVersions = draft?.versions.A.promptId === prompt.id ? draft.versions : undefined;
  return <Form label={draft ? 'Save experiment' : live ? 'Create experiment' : 'Start evaluation'} onSubmit={async data => {
    const model: Model = { provider: text(data, 'provider') as Provider, model: text(data, 'model'), maxTokens: Number(text(data, 'maxTokens')) };
    const comparison = { name: text(data, 'name'), versionA: text(data, 'versionA'), versionB: text(data, 'versionB'), model };
    if (live) {
      const result = await api<LiveDetail>(draft ? `/experiments/${draft.id}` : '/experiments', {
        method: draft ? 'PUT' : 'POST', body: { ...comparison, splitB, outcome: text(data, 'outcome') },
      });
      navigate(`/live/${result.id}`);
    } else {
      const result = await api<Evaluation>('/evaluations', { method: 'POST', body: {
        ...comparison, datasetId: text(data, 'datasetId'),
        judge: judge ? { provider: text(data, 'judgeProvider'), model: text(data, 'judgeModel'), rubric: text(data, 'rubric') } : undefined,
      } });
      navigate(`/evaluations/${result.id}`);
    }
  }}>
    <Field label={live ? 'Experiment name' : 'Evaluation name'}><input name="name" required maxLength={120}
      defaultValue={draft?.name} placeholder={live ? 'Support reply rollout' : 'Support reply comparison'} /></Field>
    <Field label="Prompt"><select value={prompt.id} onChange={event => setPrompt(event.target.value)}>
      {prompts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></Field>
    <div className="field-grid" key={prompt.id}>
      <Field label="Variant A"><select name="versionA" defaultValue={draftVersions?.A.id ?? prompt.versions[1].id} required>
        {prompt.versions.map(version => <option key={version.id} value={version.id}>Version {version.number}</option>)}
      </select></Field>
      <Field label="Variant B"><select name="versionB" defaultValue={draftVersions?.B.id ?? prompt.versions[0].id} required>
        {prompt.versions.map(version => <option key={version.id} value={version.id}>Version {version.number}</option>)}
      </select></Field>
    </div>
    {!live && <Field label="Dataset"><select name="datasetId" required>
      {datasets.map(dataset => <option key={dataset.id} value={dataset.id}>{dataset.name} ({caseCount(dataset.cases.length)})</option>)}
    </select></Field>}
    <div className="subheading"><h2>Shared model settings</h2></div>
    <ModelFields options={config.providers} initial={draft?.model} />
    <Field label="Maximum output tokens"><input name="maxTokens" required type="number" min={64} max={4096} defaultValue={draft?.model.maxTokens ?? 512} /></Field>
    {live ? <>
      <div className="subheading"><h2>Live measurement</h2></div>
      <Field label="Outcome name" hint="Report one true or false result for each subject.">
        <input name="outcome" required maxLength={120} defaultValue={draft?.outcome} placeholder="Issue resolved" />
      </Field>
      <div className="split-field">
        <div className="traffic-labels"><span><VariantLabel variant="A" />{100 - splitB}%</span><span><VariantLabel variant="B" />{splitB}%</span></div>
        <Field label="Traffic to variant B"><input type="range" min={1} max={99} value={splitB} onChange={event => setSplit(Number(event.target.value))} /></Field>
      </div>
    </> : <>
      <div className="subheading"><h2>AI judge</h2></div>
      {judgeOptions.length ? <label className="checkbox-field"><input type="checkbox" checked={judge} onChange={event => setJudge(event.target.checked)} />Score each answer with a rubric</label>
        : <p className="subtle">Configure OpenAI or Anthropic in <Link to="/setup">Setup</Link> to enable rubric scoring.</p>}
      {judge && <><ModelFields options={judgeOptions} judge /><Field label="Rubric" hint="Describe what earns a score of 1 to 5.">
        <textarea name="rubric" rows={4} required maxLength={4000} />
      </Field></>}
    </>}
  </Form>;
}

function ModelFields({ options, judge = false, initial }: { options: ProviderOption[]; judge?: boolean; initial?: Model }) {
  const [provider, setProvider] = useState(initial?.provider ?? options[0].provider);
  const [model, setModel] = useState(initial?.model ?? options[0].model);
  return <div className="field-grid">
    <Field label={judge ? 'Judge provider' : 'Provider'}><select name={judge ? 'judgeProvider' : 'provider'} value={provider} onChange={event => {
      const selected = options.find(item => item.provider === event.target.value)!;
      setProvider(selected.provider);
      setModel(selected.model);
    }}>
      {options.map(item => <option key={item.provider} value={item.provider} disabled={!item.available}>{providerNames[item.provider]}{item.available ? '' : ' (key required)'}</option>)}
    </select></Field>
    <Field label={judge ? 'Judge model ID' : 'Model ID'}><input name={judge ? 'judgeModel' : 'model'} value={model}
      onChange={event => setModel(event.target.value)} readOnly={provider === 'demo'} required maxLength={160} placeholder="Provider model ID" /></Field>
  </div>;
}
