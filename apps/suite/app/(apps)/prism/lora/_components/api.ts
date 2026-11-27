// Talking to the LoRA Maker's API (app/api/lora). Errors come back as readable messages; a refusal
// because the graphics card is busy (or a download is needed) carries its list of reasons.

export class ApiError extends Error {
  reasons: string[];
  constructor(message: string, reasons: string[] = []) {
    super(message);
    this.reasons = reasons;
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/lora${path}`, { cache: 'no-store', ...init });
  const data = (await res.json().catch(() => ({}))) as { error?: string; reasons?: string[] };
  if (!res.ok) throw new ApiError(data.error ?? 'Something went wrong.', data.reasons ?? []);
  return data as T;
}

export const sendJson = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});