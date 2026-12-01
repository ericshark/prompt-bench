import { diffLines } from 'diff';
import { FileJson, GitBranch, Layers3, Plus, Table2, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { datasetSchema, ruleNames, variableNames } from '../shared/domain.js';
import type { Case, Dataset, DatasetInput, Prompt, PromptVersion, Rule } from '../shared/domain.js';
import { api, caseCount, date, download, message, parseJson, useResource } from './client.js';
import { CreateLink, Empty, Field, Form, InlineError, LoadState, PageHeading, PanelHeader, RowLink, text } from './ui.js';

export function Prompts() {
  const { data, error, refresh } = useResource<Prompt[]>('/prompts');
  return <>
    <PageHeading title="Prompt library" description="Save prompt templates and trace how they change over time." action={<CreateLink to="/prompts/new">New prompt</CreateLink>} />
    {!data ? <LoadState error={error} retry={refresh} /> : <section className="panel list-panel">
      {data.length ? data.map(prompt => <RowLink key={prompt.id} to={`/prompts/${prompt.id}`} title={prompt.name}
        detail={prompt.description || `Created ${date(prompt.createdAt)}`} icon={<Layers3 size={20} />}
        end={<span className="quiet-label">{prompt.versions.length} {prompt.versions.length === 1 ? 'version' : 'versions'}</span>} />)
        : <Empty title="No prompts saved" description="Create a template to start its version history." />}
    </section>}
  </>;
}

export function NewPrompt() {
  const navigate = useNavigate();
  return <>
    <PageHeading title="New prompt" description="Save the initial version of a reusable prompt template." back={{ to: '/prompts', label: 'Prompt library' }} />
    <Form label="Create prompt" onSubmit={async data => {
      const prompt = await api<Prompt>('/prompts', { method: 'POST', body: {
        name: text(data, 'name'), description: text(data, 'description'), text: text(data, 'text'), note: text(data, 'note'),
      } });
      navigate(`/prompts/${prompt.id}`);
    }}>
      <Field label="Prompt name"><input name="name" required maxLength={120} placeholder="Support reply" /></Field>
      <Field label="Description"><input name="description" maxLength={500} /></Field>
      <Field label="Prompt template" hint="Use double braces for a variable, for example {{message}}."><textarea className="code-input" name="text" required maxLength={20000} rows={9} /></Field>
      <Field label="Change note"><input name="note" maxLength={500} /></Field>
    </Form>
  </>;
}

export function PromptPage() {
  const { id } = useParams();
  const resource = useResource<Prompt>(`/prompts/${id}`);
  if (!resource.data) return <LoadState error={resource.error} retry={resource.refresh} />;
  return <PromptDetail key={resource.data.id} prompt={resource.data} />;
}

function PromptDetail({ prompt }: { prompt: Prompt }) {
  const [versionId, setVersionId] = useState(prompt.versions[0].id);
  const [baseId, setBaseId] = useState(prompt.versions[1]?.id ?? '');
  const [showDiff, setShowDiff] = useState(false);
  const version = prompt.versions.find(item => item.id === versionId) ?? prompt.versions[0];
  const base = prompt.versions.find(item => item.id === baseId);
  const variables = variableNames(version.text);
  return <>
    <PageHeading title={prompt.name} description={prompt.description || 'Browse saved versions of this template.'} back={{ to: '/prompts', label: 'Prompt library' }}
      action={<CreateLink to={`/prompts/${prompt.id}/versions/new?from=${version.id}`}>New version</CreateLink>} />
    <div className="detail-grid">
      <aside className="panel history">
        <PanelHeader title="Version history" />
        {prompt.versions.map(item => <button className={`version-button ${item.id === version.id ? 'selected' : ''}`} key={item.id}
          aria-pressed={item.id === version.id} onClick={() => setVersionId(item.id)}>
          <GitBranch size={16} /><span><strong>Version {item.number}</strong><small>{item.note || date(item.createdAt)}</small></span>
        </button>)}
      </aside>
      <section className="panel detail-content">
        <PanelHeader title={`Version ${version.number}`} description={`Saved ${date(version.createdAt)}`} aside={prompt.versions.length > 1 &&
          <button className="button" onClick={() => setShowDiff(value => !value)}>{showDiff ? 'Show template' : 'Compare versions'}</button>} />
        {showDiff && base ? <>
          <Field label="Compare with"><select value={base.id} onChange={event => setBaseId(event.target.value)}>
            {prompt.versions.map(item => <option key={item.id} value={item.id}>Version {item.number}</option>)}
          </select></Field>
          <VersionDiff a={base} b={version} />
        </> : <pre className="code-surface">{version.text}</pre>}
        {variables.length > 0 && <div className="variables"><span>Variables</span>{variables.map(variable => <code key={variable}>{variable}</code>)}</div>}
        <div className="content-actions">
          {version.id !== prompt.versions[0].id && <Link className="button" to={`/prompts/${prompt.id}/versions/new?from=${version.id}&restore=true`}>Restore as new version</Link>}
          {prompt.versions.length > 1 && <Link className="button primary" to={`/evaluations/new?prompt=${prompt.id}`}>Set up evaluation</Link>}
        </div>
      </section>
    </div>
  </>;
}

function VersionDiff({ a, b }: { a: PromptVersion; b: PromptVersion }) {
  const changes = diffLines(a.text, b.text);
  return <div className="output-grid diff-grid">
    <div><h3>Version {a.number}</h3><pre className="code-surface">{changes.filter(change => !change.added).map((change, index) =>
      <span key={index} className={change.removed ? 'diff-removed' : undefined}>{change.value}</span>)}</pre></div>
    <div><h3>Version {b.number}</h3><pre className="code-surface">{changes.filter(change => !change.removed).map((change, index) =>
      <span key={index} className={change.added ? 'diff-added' : undefined}>{change.value}</span>)}</pre></div>
  </div>;
}

export function NewVersion() {
  const { id } = useParams();
  const { data: prompt, error, refresh } = useResource<Prompt>(`/prompts/${id}`);
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  if (!prompt) return <LoadState error={error} retry={refresh} />;
  const base = prompt.versions.find(version => version.id === params.get('from')) ?? prompt.versions[0];
  const restore = params.get('restore') === 'true';
  return <>
    <PageHeading title={restore ? `Restore version ${base.number}` : 'New prompt version'} description={`Save a new version of ${prompt.name}.`} back={{ to: `/prompts/${id}`, label: prompt.name }} />
    <Form label={restore ? 'Restore as new version' : 'Save version'} onSubmit={async data => {
      await api(`/prompts/${id}/versions`, { method: 'POST', body: { text: restore ? base.text : text(data, 'text'), note: text(data, 'note') } });
      navigate(`/prompts/${id}`);
    }}>
      <Field label="Prompt template" hint="Use {{variable}} to insert an input value.">
        <textarea className="code-input" name="text" readOnly={restore} required rows={10} maxLength={20000} defaultValue={base.text} />
      </Field>
      <Field label="Change note"><input name="note" maxLength={500} defaultValue={restore ? `Restore version ${base.number}.` : ''} /></Field>
    </Form>
  </>;
}

export function Datasets() {
  const { data, error, refresh } = useResource<Dataset[]>('/datasets');
  return <>
    <PageHeading title="Datasets" description="Curate the cases both prompt versions will see." action={<CreateLink to="/datasets/new">New dataset</CreateLink>} />
    {!data ? <LoadState error={error} retry={refresh} /> : <section className="panel list-panel">
      {data.length ? data.map(dataset => <RowLink key={dataset.id} to={`/datasets/${dataset.id}`} title={dataset.name}
        detail={dataset.description || `Updated ${date(dataset.updatedAt)}`} icon={<Table2 size={19} />}
        end={<span className="quiet-label">{caseCount(dataset.cases.length)}</span>} />)
        : <Empty title="No datasets saved" description="Add a case by hand or import a dataset from JSON." />}
    </section>}
  </>;
}

type CaseDraft = Omit<Case, 'inputs'> & { key: string; inputText: string };
const draft = (item?: Case): CaseDraft => ({
  key: crypto.randomUUID(), name: item?.name ?? '', inputText: JSON.stringify(item?.inputs ?? { message: '' }, null, 2),
  reference: item?.reference ?? '', rules: item?.rules ?? [],
});

export function EditDataset() {
  const { id } = useParams();
  return id ? <ExistingDataset id={id} /> : <DatasetEditor />;
}

function ExistingDataset({ id }: { id: string }) {
  const { data, error, refresh } = useResource<Dataset>(`/datasets/${id}`);
  return data ? <DatasetEditor key={data.id} dataset={data} /> : <LoadState error={error} retry={refresh} />;
}

function DatasetEditor({ dataset }: { dataset?: Dataset }) {
  const [name, setName] = useState(dataset?.name ?? '');
  const [description, setDescription] = useState(dataset?.description ?? '');
  const [cases, setCases] = useState(() => dataset ? dataset.cases.map(draft) : [draft()]);
  const [importError, setImportError] = useState<string>();
  const file = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  function update(key: string, values: Partial<CaseDraft>) {
    setCases(items => items.map(item => item.key === key ? { ...item, ...values } : item));
  }
  async function importFile(upload: File) {
    setImportError(undefined);
    try {
      if (upload.size > 12 * 1024 * 1024) throw new Error('Choose a JSON file under 12 MB.');
      const body = datasetSchema.safeParse(parseJson(await upload.text()));
      if (!body.success) {
        const issue = body.error.issues[0];
        throw new Error(`${issue.path.join('.') || 'Dataset'}: ${issue.message}`);
      }
      setName(body.data.name);
      setDescription(body.data.description);
      setCases(body.data.cases.map(draft));
    } catch (error) {
      setImportError(message(error));
    }
  }
  return <>
    <PageHeading title={dataset?.name ?? 'New dataset'} description="Use the same cases and checks to evaluate both outputs." back={{ to: '/datasets', label: 'Datasets' }}
      action={<div className="button-group">
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={event => {
          const upload = event.target.files?.[0];
          if (upload) void importFile(upload);
          event.target.value = '';
        }} />
        <button type="button" className="button" onClick={() => file.current?.click()}><FileJson size={17} />Import JSON</button>
        {dataset && <button className="button" onClick={() => download(dataset.name, { name: dataset.name, description: dataset.description, cases: dataset.cases })}>Export saved JSON</button>}
      </div>} />
    {importError && <InlineError>{importError}</InlineError>}
    <Form label="Save dataset" onSubmit={async () => {
      const body: DatasetInput = {
        name, description, cases: cases.map((item, index) => {
          try {
            return { name: item.name, inputs: parseJson(item.inputText) as Case['inputs'], reference: item.reference || undefined, rules: item.rules };
          } catch {
            throw new Error(`Case ${index + 1} has invalid input JSON.`);
          }
        }),
      };
      const saved = await api<Dataset>(`/datasets${dataset ? `/${dataset.id}` : ''}`, { method: dataset ? 'PUT' : 'POST', body });
      navigate(dataset ? '/datasets' : `/datasets/${saved.id}`);
    }}>
      <Field label="Dataset name"><input value={name} onChange={event => setName(event.target.value)} required maxLength={120} /></Field>
      <Field label="Description"><input value={description} onChange={event => setDescription(event.target.value)} maxLength={500} /></Field>
      <div className="subheading"><h2>Cases</h2><small>{cases.length} of 100</small></div>
      {cases.map((item, index) => <CaseEditor key={item.key} item={item} index={index}
        update={values => update(item.key, values)} remove={() => setCases(items => items.filter(other => other.key !== item.key))} />)}
      <button type="button" className="button" disabled={cases.length >= 100}
        onClick={() => setCases(items => [...items, draft()])}><Plus size={16} />Add case</button>
    </Form>
  </>;
}

function CaseEditor({ item, index, update, remove }: {
  item: CaseDraft; index: number; update: (values: Partial<CaseDraft>) => void; remove: () => void;
}) {
  const initiallyOpen = useRef(index === 0 || !item.name).current;
  const changeRule = (index: number, rule: Rule) => update({ rules: item.rules.map((value, i) => i === index ? rule : value) });
  return <details className="case-editor" open={initiallyOpen || undefined}>
    <summary><strong>{item.name || `Case ${index + 1}`}</strong><span>{item.rules.length} checks</span></summary>
    <div className="case-editor-content">
      <Field label="Case name"><input value={item.name} onChange={event => update({ name: event.target.value })} required maxLength={120} /></Field>
      <Field label="Input variables (JSON)" hint="Use a JSON object with string values."><textarea className="code-input" rows={3}
        value={item.inputText} onChange={event => update({ inputText: event.target.value })} required /></Field>
      <Field label="Reference answer"><textarea rows={2} value={item.reference} maxLength={10000} onChange={event => update({ reference: event.target.value })} /></Field>
      {item.rules.map((rule, ruleIndex) => <div className="rule-editor" key={ruleIndex}>
        <select aria-label={`Check ${ruleIndex + 1} type`} value={rule.kind} onChange={event => {
          const kind = event.target.value as Rule['kind'];
          changeRule(ruleIndex, kind === 'json' ? { kind } : { kind, value: 'value' in rule ? rule.value : '' });
        }}>
          {(Object.entries(ruleNames)).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select>
        {rule.kind !== 'json' && <input aria-label={`Check ${ruleIndex + 1} text`} required maxLength={4000} value={rule.value}
          onChange={event => changeRule(ruleIndex, { kind: rule.kind, value: event.target.value })} />}
        <button type="button" className="button icon-button" aria-label={`Remove check ${ruleIndex + 1}`}
          onClick={() => update({ rules: item.rules.filter((_rule, i) => i !== ruleIndex) })}><Trash2 size={16} /></button>
      </div>)}
      <div className="button-group">
        <button type="button" className="button" disabled={item.rules.length >= 20}
          onClick={() => update({ rules: [...item.rules, { kind: 'contains', value: '' }] })}><Plus size={15} />Add check</button>
        <button type="button" className="button danger" onClick={remove}><Trash2 size={16} />Remove case</button>
      </div>
    </div>
  </details>;
}
