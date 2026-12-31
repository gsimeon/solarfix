let sessionToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function getAuthToken(): string | null {
  return sessionToken;
}

export function setAuthToken(token: string | null): void {
  sessionToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function appendAuthQueryParam(url: string): string {
  if (!sessionToken || !url) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}sessionToken=${encodeURIComponent(sessionToken)}`;
}

/**
 * Exchanges the in-memory Bearer session token for a short-lived, single-use
 * WebSocket ticket so long-lived session tokens never appear in WS URLs.
 */
export async function createWsUrlWithTicket(baseWsUrl: string): Promise<string> {
  if (!sessionToken) {
    throw new Error('Authentication required before opening live socket.');
  }
  const response = await apiFetch('/api/auth/ws-ticket', { method: 'POST' });
  if (!response.ok) {
    throw new Error('Failed to issue WebSocket ticket.');
  }
  const data = (await response.json()) as { ticket?: string };
  if (!data.ticket) {
    throw new Error('Invalid WebSocket ticket response.');
  }
  const separator = baseWsUrl.includes('?') ? '&' : '?';
  return `${baseWsUrl}${separator}wsTicket=${encodeURIComponent(data.ticket)}`;
}

/**
 * Authenticated fetch wrapper that attaches the in-memory Bearer session token
 * to same-origin /api/* requests without modifying window.fetch.
 */
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const rawUrl =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;

  let isSameOriginApi = false;
  let pathname = '';
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    isSameOriginApi =
      parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/');
    pathname = parsed.pathname;
  } catch {
    isSameOriginApi = false;
  }

  if (!isSameOriginApi || !sessionToken) {
    return window.fetch(input, init);
  }

  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }
  if (!headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${sessionToken}`);
  }

  const response = await window.fetch(input, { ...init, headers });
  if (response.status === 401 && !pathname.startsWith('/api/auth/')) {
    unauthorizedHandler?.();
  }
  return response;
}
