import { AlertCircle, ArrowLeft, ArrowUpRight, CircleHelp, ChevronRight, LoaderCircle, Plus } from 'lucide-react';
import { cloneElement, useId, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { providerNames, type Provider, type Variant } from '../shared/domain.js';
import { message } from './client.js';

export function PageHeading({ title, description, action, back }: {
  title: string; description?: string; action?: ReactNode; back?: { to: string; label: string };
}) {
  return <header className="page-heading">
    <div>
      {back && <Link className="back-link" to={back.to}><ArrowLeft size={15} />{back.label}</Link>}
      <h1>{title}</h1>
      {description && <p>{description}</p>}
    </div>
    {action}
  </header>;
}

export function CreateLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="button primary"><Plus size={17} />{children}</Link>;
}

export function MoreLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="more-link">{children}<ArrowUpRight size={15} /></Link>;
}

export function PanelHeader({ title, description, aside }: { title: string; description?: string; aside?: ReactNode }) {
  return <div className="panel-heading">
    <div><h2>{title}</h2>{description && <p>{description}</p>}</div>
    {aside}
  </div>;
}

export function Status({ value }: { value: string }) {
  const labels: Record<string, string> = { ok: 'Success', error: 'Error', incomplete: 'Incomplete', refused: 'Refused' };
  return <span className={`status status-${value}`}><span aria-hidden="true" />{labels[value] ?? value}</span>;
}

export function VariantLabel({ variant, version }: { variant: Variant; version?: number }) {
  return <span className={`variant-label variant-${variant.toLowerCase()}`}>
    <b>{variant}</b>{version !== undefined && <span>v{version}</span>}
  </span>;
}

export function ProviderLabel({ provider }: { provider: Provider }) {
  return <span className={`provider-label ${provider === 'demo' ? 'demo-label' : ''}`}>{providerNames[provider]}</span>;
}

export function InlineError({ children }: { children: ReactNode }) {
  return <p className="inline-error" role="alert"><AlertCircle size={17} />{children}</p>;
}

export function LoadState({ error, retry }: { error?: string; retry?: () => void }) {
  return <div className="load-state" role={error ? undefined : 'status'}>{error
    ? <><InlineError>{error}</InlineError>{retry && <button className="button" onClick={retry}>Try again</button>}</>
    : <><LoaderCircle size={20} className="spinner" />Loading workspace…</>}
  </div>;
}

export function Empty({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <div className="empty-state"><CircleHelp size={25} /><h3>{title}</h3><p>{description}</p>{action}</div>;
}

export function Field({ label, hint, children }: {
  label: string; hint?: string; children: ReactElement<{ id?: string; 'aria-describedby'?: string }>;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    {cloneElement(children, { id, 'aria-describedby': hintId })}
    {hint && <small id={hintId}>{hint}</small>}
  </div>;
}

export function useAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function run(action: () => Promise<unknown>) {
    setPending(true);
    setError(undefined);
    try {
      await action();
    } catch (error) {
      setError(message(error));
    } finally {
      setPending(false);
    }
  }
  return { pending, error, run };
}

export function Form({ children, label, onSubmit }: {
  children: ReactNode; label: string; onSubmit: (data: FormData) => Promise<unknown>;
}) {
  const action = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void action.run(() => onSubmit(data));
  }
  return <form className="form-panel" onSubmit={submit}>
    <fieldset disabled={action.pending}>{children}</fieldset>
    {action.error && <InlineError>{action.error}</InlineError>}
    <div className="form-actions">
      <button className="button primary" disabled={action.pending} type="submit">{action.pending && <LoaderCircle size={15} className="spinner" />}{label}</button>
    </div>
  </form>;
}

export function RowLink({ to, title, detail, end, icon }: {
  to: string; title: string; detail: string; end?: ReactNode; icon?: ReactNode;
}) {
  return <Link className="row-link" to={to}>
    {icon && <span className="row-icon">{icon}</span>}
    <span className="row-name"><strong>{title}</strong><small>{detail}</small></span>
    {end && <span className="row-end">{end}</span>}
    <ChevronRight size={17} className="row-chevron" />
  </Link>;
}

export const text = (data: FormData, key: string) => String(data.get(key) ?? '');
