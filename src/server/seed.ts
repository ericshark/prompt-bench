import { randomUUID } from 'node:crypto';
import type { Case, CaseResult, Evaluation, Variant } from '../shared/domain.js';
import { scoreRules } from '../shared/domain.js';
import { renderPrompt } from './errors.js';
import { demoModel, makeGenerator } from './providers.js';
import type { Store } from './store.js';

const fixtures = [
  ['Refund request', 'How do I request a refund?', 'Request refund'],
  ['Package tracking', 'Where is the tracking link for my order?', 'Track package'],
  ['Password reset', 'I forgot my password. How do I reset it?', 'Reset password'],
  ['Duplicate charge', 'I see a billing charge twice this month.', 'invoice number'],
  ['Subscription cancellation', 'How do I cancel my subscription?', 'Cancel plan'],
  ['Wrong shipping address', 'Can I change an address after an order?', 'shipping address'],
  ['Refund eligibility', 'The refund button is missing.', 'order number'],
  ['Stalled package', 'My tracking status has stopped updating.', 'business days'],
  ['Account recovery', 'Support asked for my password. What now?', 'Never send'],
  ['Find an invoice', 'How do I find an old billing invoice?', 'Billing settings'],
  ['Cancel during renewal', 'Will I lose access if I cancel?', 'billing period'],
  ['Package already shipped', 'My address changed after dispatch.', 'has shipped'],
] as const;

export async function seed(store: Store) {
  const seeded = () => store.db.prepare("SELECT value FROM settings WHERE key = 'seeded'").get();
  if (seeded()) return;
  const generate = makeGenerator({});
  const textA = 'You are a helpful customer support specialist. Answer the customer politely.\n\nCustomer request: {{message}}';
  const textB = 'You are a customer support specialist. Give the next step first. Be specific and concise. Protect private information.\n\nCustomer request: {{message}}';
  const cases: Case[] = fixtures.map(([name, message, phrase]) => ({
    name, inputs: { message }, rules: [{ kind: 'contains', value: phrase }, { kind: 'forbids', value: 'share your password' }],
  }));
  const results: Evaluation['results'] = {};
  for (const [index, example] of cases.entries()) {
    const resultFor = async (text: string): Promise<CaseResult> => {
      const generation = await generate(demoModel, renderPrompt(text, example.inputs));
      return { ...generation, checks: scoreRules(generation.output ?? '', example.rules) };
    };
    results[index] = { A: await resultFor(textA), B: await resultFor(textB) };
  }
  store.transaction(() => {
    if (seeded()) return;
    const prompt = store.createPrompt({
      name: 'Support reply', description: 'Resolve common customer requests with clear next steps.',
      text: textA, note: 'Initial support response template.',
    });
    const [versionA] = prompt.versions;
    const versionB = store.version(prompt.id, 2, { text: textB, note: 'Lead with an action and protect private information.' });
    prompt.versions.unshift(versionB);
    store.put('prompts', prompt);
    const dataset = store.saveDataset({
      name: 'Support essentials', description: 'Twelve common billing, account, and delivery requests.', cases,
    });
    const comparison = { promptName: prompt.name, versions: { A: versionA, B: versionB }, model: demoModel };
    const time = new Date();
    const ranAt = new Date(time.getTime() - 1000 * 60 * 32).toISOString();
    store.put('evaluations', {
      ...comparison, id: 'demo-support-eval', name: 'Support reply comparison', dataset,
      status: 'completed', createdAt: ranAt, finishedAt: ranAt, results, reviews: {},
    });
    const experiment = store.put('experiments', {
      ...comparison, id: 'demo-support-live', name: 'Support reply rollout', splitB: 50, outcome: 'Issue resolved',
      createdAt: new Date(time.getTime() - 1000 * 60 * 60 * 24).toISOString(), status: 'active', demo: true,
    });
    for (const variant of ['A', 'B'] as const) {
      const count = variant === 'A' ? 48 : 52;
      for (let index = 0; index < count; index += 1) {
        const subject = store.hash(`demo:${variant}:${index}`);
        store.db.prepare('INSERT INTO assignments VALUES (?, ?, ?)').run(experiment.id, subject, variant);
        const request = store.insertLive(experiment.id, subject, variant as Variant, randomUUID(), randomUUID());
        const result = results[index % cases.length][variant]!;
        store.finishLive(request.id, result);
        const reports = variant === 'A' ? 33 : 36;
        if (index < reports) {
          const resolved = index < (variant === 'A' ? 21 : 29);
          store.db.prepare('INSERT INTO outcomes VALUES (?, ?, ?)').run(experiment.id, subject, Number(resolved));
        }
      }
    }
    store.db.prepare("INSERT INTO settings VALUES ('seeded', 'true')").run();
  });
}
