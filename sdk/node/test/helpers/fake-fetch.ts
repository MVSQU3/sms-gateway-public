export interface Call {
  url: string;
  init: RequestInit & { headers: Record<string, string> };
}

export type Responder = (call: Call, n: number) => Response | Promise<Response>;

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

/** fetch simulé : enregistre les appels, répond via `responder` (n = rang de l'appel, depuis 0). */
export function fakeFetch(responder: Responder) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init: init as Call["init"] };
    calls.push(call);
    return responder(call, calls.length - 1);
  }) as typeof fetch;
  return { fetch: fn, calls };
}

export const ID = "0b9d6c1e-5b7e-4f3a-9a52-3c1f2d4e5a6b";

export function msg(status: string, extra: Record<string, unknown> = {}) {
  return {
    messageId: ID, to: "+22501020304", status, failureReason: null,
    createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:01.000Z",
    sentAt: null, deliveredAt: null, ...extra,
  };
}
