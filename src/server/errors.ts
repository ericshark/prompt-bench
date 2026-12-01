import type { Case } from '../shared/domain.js';
import { missingVariables } from '../shared/domain.js';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export function badRequest(message: string) {
  return new ApiError(400, 'invalid_input', message);
}

export function renderPrompt(text: string, inputs: Case['inputs']) {
  const missing = missingVariables(text, inputs);
  if (missing.length) throw badRequest(`Missing prompt variables: ${missing.join(', ')}.`);
  return text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_match, name: string) => inputs[name]);
}
