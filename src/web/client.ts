import { useCallback, useEffect, useState } from 'react';
import type { EvaluationStatus, Model, ProviderOption } from '../shared/domain.js';

export type Config = { providers: ProviderOption[]; liveApiEnabled: boolean };
export type RunSummary = {
  id: string; name: string; promptName: string; status: EvaluationStatus; model: Model;
  datasetName: string; caseCount: number; versionA: number; versionB: number; createdAt: string; done: number;
};

export async function api<T>(path: string, options?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: options?.method,
    headers: options?.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: options?.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options?.signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message ?? 'The request failed.');
  return data as T;
}

type State<T> = { path?: string; data?: T; error?: string };
export function useResource<T>(path?: string, interval?: number) {
  const [state, setState] = useState<State<T>>({ path });
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    if (!path) return;
    const requestPath = path;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const data = await api<T>(requestPath, { signal: controller.signal });
        if (!controller.signal.aborted) setState({ path, data });
      } catch (error) {
        if (!controller.signal.aborted) {
          setState(previous => ({ ...(previous.path === path ? previous : { path }), error: message(error) }));
        }
      } finally {
        if (interval && !controller.signal.aborted) timer = setTimeout(load, interval);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [path, attempt, interval]);
  return { ...(state.path === path ? state : { path }), refresh };
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Enter valid JSON.');
  }
}

const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
export const number = (value: number | null) => value === null ? '–' : numberFormat.format(value);
export const ms = (value: number | null) => value === null ? '–' : `${number(value)} ms`;
export const pct = (value: number | null) => value === null ? '–' : `${number(value)}%`;
export const date = (value: string) => dateFormat.format(new Date(value));
export const caseCount = (value: number) => `${value} ${value === 1 ? 'case' : 'cases'}`;

export function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
