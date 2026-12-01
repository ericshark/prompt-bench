import '@fontsource-variable/manrope';
import './styles.css';
import { Activity, BookOpen, ChevronRight, CircleHelp, FlaskConical, Layers3, LayoutDashboard, Menu, Radio, Split, Table2, X } from 'lucide-react';
import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { NewComparison } from './ComparisonForm.js';
import { EvaluationList, EvaluationPage } from './Evaluation.js';
import { Datasets, EditDataset, NewPrompt, NewVersion, PromptPage, Prompts } from './Library.js';
import { LiveList, LivePage } from './LivePage.js';
import { Overview } from './Overview.js';
import { Setup } from './Setup.js';
import { PageHeading } from './ui.js';

const links = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/prompts', label: 'Prompt library', icon: Layers3 },
  { to: '/datasets', label: 'Datasets', icon: Table2 },
  { to: '/evaluations', label: 'Offline evaluations', icon: FlaskConical },
  { to: '/live', label: 'Live experiments', icon: Radio },
];

function App() {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const section = links.find(link => link.to !== '/' && location.pathname.startsWith(link.to))?.label
    ?? (location.pathname.startsWith('/setup') ? 'Setup' : 'Overview');
  useEffect(() => {
    if (!location.hash) window.scrollTo(0, 0);
  }, [location.pathname, location.hash]);
  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const mobile = window.matchMedia('(max-width: 920px)');
    const onResize = () => { if (!mobile.matches) setOpen(false); };
    mobile.addEventListener('change', onResize);
    return () => mobile.removeEventListener('change', onResize);
  }, [open]);
  function closeNavigation() {
    setOpen(false);
    requestAnimationFrame(() => menuButton.current?.focus());
  }
  return <div className="workspace">
    <a className="skip-link" href="#main">Skip to content</a>
    {open && <button aria-label="Dismiss navigation" tabIndex={-1} className="nav-scrim" onClick={closeNavigation} />}
    <aside id="workspace-nav" className={`sidebar ${open ? 'is-open' : ''}`} onKeyDown={event => {
      if (open && event.key === 'Escape') closeNavigation();
    }}>
      <div className="brand-row">
        <Link className="brand" to="/" onClick={() => setOpen(false)} aria-label="Prompt Bench home">
          <span className="logo"><Split size={22} strokeWidth={2.3} /></span>
          <span>Prompt Bench<small>Experiment workspace</small></span>
        </Link>
        <button ref={closeButton} className="mobile-close" aria-label="Close navigation" onClick={closeNavigation}><X size={21} /></button>
      </div>
      <nav aria-label="Workspace navigation" className="workspace-links">
        {links.map(({ to, label, icon: Icon }) => <NavLink key={to} to={to} end={to === '/'} onClick={() => setOpen(false)}>
          <Icon size={19} strokeWidth={1.8} />{label}
        </NavLink>)}
      </nav>
      <div className="sidebar-bottom">
        <NavLink to="/setup" onClick={() => setOpen(false)}><CircleHelp size={19} strokeWidth={1.8} />Setup & API</NavLink>
        <span className="connection"><span aria-hidden="true" />Local workspace</span>
      </div>
    </aside>
    <div className="workspace-content" inert={open}>
      <header className="topbar">
        <button ref={menuButton} className="mobile-menu button icon-button" aria-label="Open navigation" aria-expanded={open} aria-controls="workspace-nav" onClick={() => setOpen(true)}><Menu size={21} /></button>
        <div className="breadcrumb"><span>Workspace</span><ChevronRight size={14} aria-hidden="true" /><strong>{section}</strong></div>
        <div className="topbar-right"><span className="local-indicator"><Activity size={16} />Local</span><Link to="/setup" className="topbar-docs"><BookOpen size={16} />API guide</Link></div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/prompts" element={<Prompts />} />
          <Route path="/prompts/new" element={<NewPrompt />} />
          <Route path="/prompts/:id" element={<PromptPage />} />
          <Route path="/prompts/:id/versions/new" element={<NewVersion />} />
          <Route path="/datasets" element={<Datasets />} />
          <Route path="/datasets/new" element={<EditDataset />} />
          <Route path="/datasets/:id" element={<EditDataset />} />
          <Route path="/evaluations" element={<EvaluationList />} />
          <Route path="/evaluations/new" element={<NewComparison />} />
          <Route path="/evaluations/:id" element={<EvaluationPage key={location.pathname} />} />
          <Route path="/live" element={<LiveList />} />
          <Route path="/live/new" element={<NewComparison live />} />
          <Route path="/live/:id/edit" element={<NewComparison live edit />} />
          <Route path="/live/:id" element={<LivePage key={location.pathname} />} />
          <Route path="/setup" element={<Setup />} />
          <Route path="*" element={<PageHeading title="Page not found" back={{ to: '/', label: 'Back to overview' }} />} />
        </Routes>
      </main>
    </div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>);
