import { z } from 'zod';

export const titleSchema = z.string().trim().min(1).max(120);
export const variablesSchema = z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(10000))
  .refine(value => Object.keys(value).length <= 40, 'Use at most 40 input variables.');
export const providerSchema = z.enum(['demo', 'openai', 'anthropic']);
const modelIdSchema = z.string().trim().min(1).max(160);
export const modelSchema = z.object({
  provider: providerSchema,
  model: modelIdSchema,
  maxTokens: z.number().int().min(64).max(4096),
});
export const judgeSchema = z.object({
  provider: z.enum(['openai', 'anthropic']),
  model: modelIdSchema,
  rubric: z.string().trim().min(1).max(4000),
});
export const versionSchema = z.object({
  text: z.string().trim().min(1).max(20000),
  note: z.string().trim().max(500).default(''),
});
export const promptSchema = versionSchema.extend({
  name: titleSchema,
  description: z.string().trim().max(500).default(''),
});
export const ruleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('json') }),
  z.object({ kind: z.enum(['exact', 'contains', 'forbids']), value: z.string().min(1).max(4000) }),
]);
export const caseSchema = z.object({
  name: titleSchema,
  inputs: variablesSchema,
  reference: z.string().max(10000).optional(),
  rules: z.array(ruleSchema).max(20).default([]),
});
export const datasetSchema = z.object({
  name: titleSchema,
  description: z.string().trim().max(500).default(''),
  cases: z.array(caseSchema).max(100),
});
export const comparisonSchema = z.object({
  name: titleSchema,
  versionA: z.string().min(1),
  versionB: z.string().min(1),
  model: modelSchema,
});
export const evaluationSchema = comparisonSchema.extend({
  datasetId: z.string().min(1),
  judge: judgeSchema.optional(),
});
export const experimentSchema = comparisonSchema.extend({
  splitB: z.number().int().min(1).max(99),
  outcome: titleSchema,
});
export const reviewSchema = z.object({
  choice: z.enum(['left', 'right', 'tie', 'skip']),
  note: z.string().trim().max(2000).default(''),
});
export const liveInputSchema = z.object({
  subjectId: z.string().trim().min(1).max(200),
  inputs: variablesSchema,
});
export const liveOutcomeSchema = z.object({
  requestId: z.string().uuid(),
  success: z.boolean(),
});

export type Provider = z.infer<typeof providerSchema>;
export type Model = z.infer<typeof modelSchema>;
export type JudgeConfig = z.infer<typeof judgeSchema>;
export type PromptInput = z.infer<typeof promptSchema>;
export type VersionInput = z.infer<typeof versionSchema>;
export type DatasetInput = z.infer<typeof datasetSchema>;
export type Case = z.infer<typeof caseSchema>;
export type Rule = z.infer<typeof ruleSchema>;
export type EvaluationInput = z.infer<typeof evaluationSchema>;
export type ExperimentInput = z.infer<typeof experimentSchema>;
export type Review = z.infer<typeof reviewSchema>;
export type LiveInput = z.infer<typeof liveInputSchema>;
export type Variant = 'A' | 'B';
export type ByVariant<T> = Record<Variant, T>;
export type PromptVersion = VersionInput & { id: string; promptId: string; number: number; createdAt: string };
export type Prompt = Pick<PromptInput, 'name' | 'description'> & {
  id: string; createdAt: string; versions: PromptVersion[];
};
export type Dataset = DatasetInput & { id: string; updatedAt: string };
export type Comparison = {
  name: string;
  promptName: string;
  versions: ByVariant<PromptVersion>;
  model: Model;
};
export type GenerationStatus = 'ok' | 'refused' | 'incomplete' | 'error' | 'interrupted';
export type Generation = {
  status: GenerationStatus;
  output?: string;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  error?: string;
};
export type JudgeResult = { score: number; rationale: string } | { error: string };
export type CaseResult = Generation & { checks: boolean[]; judge?: JudgeResult };
export type EvaluationStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'interrupted';
export type Evaluation = Comparison & {
  id: string;
  dataset: Dataset;
  status: EvaluationStatus;
  judge?: JudgeConfig;
  createdAt: string;
  finishedAt?: string;
  results: Record<number, Partial<ByVariant<CaseResult>>>;
  reviews: Record<number, Review>;
};
export type ExperimentStatus = 'draft' | 'active' | 'paused' | 'ended';
export type Experiment = Comparison & {
  id: string;
  splitB: number;
  outcome: string;
  status: ExperimentStatus;
  createdAt: string;
  demo?: boolean;
};
export type ProviderOption = { provider: Provider; available: boolean; model: string };
export type GenerationMetrics = {
  calls: number; successful: number; errors: number; pending: number;
  medianMs: number | null; p95Ms: number | null;
  inputTokens: number | null; outputTokens: number | null; usageSamples: number;
};
export type LiveMetric = GenerationMetrics & {
  assigned: number; exposed: number; feedback: number; success: number;
};
export type LiveDetail = Experiment & { metrics: ByVariant<LiveMetric> };
export type LiveResponse = { requestId: string; variant: Variant; versionId: string; output: string };

export const variants = ['A', 'B'] as const;
export const providerNames: Record<Provider, string> = { demo: 'Demo', openai: 'OpenAI', anthropic: 'Anthropic' };
export const ruleNames: Record<Rule['kind'], string> = {
  exact: 'Exact text', contains: 'Required phrase', forbids: 'Forbidden phrase', json: 'Valid JSON',
};

export function variableNames(text: string) {
  return [...new Set(Array.from(text.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g), match => match[1]))];
}

export function missingVariables(text: string, inputs: Case['inputs']) {
  return variableNames(text).filter(name => !Object.hasOwn(inputs, name));
}

export function reviewOrder(caseIndex: number): [Variant, Variant] {
  return caseIndex % 2 === 0 ? ['B', 'A'] : ['A', 'B'];
}

export function scoreRules(output: string, rules: Rule[]) {
  return rules.map(rule => {
    switch (rule.kind) {
      case 'exact': return output.trim() === rule.value.trim();
      case 'contains': return output.toLowerCase().includes(rule.value.toLowerCase());
      case 'forbids': return !output.toLowerCase().includes(rule.value.toLowerCase());
      case 'json':
        try {
          JSON.parse(output);
          return true;
        } catch {
          return false;
        }
    }
  });
}
