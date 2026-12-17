import { QueryClient, QueryFunction } from "@tanstack/react-query";

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    let errorMessage: string;
    try {
      const json = await res.json();
      errorMessage = json.message || res.statusText;
    } catch {
      errorMessage = await res.text() || res.statusText;
    }
    throw new Error(`${res.status}: ${errorMessage}`);
  }
}

export function sessionFetch(url: string, options: RequestInit): Promise<Response> {
  const csrfToken = typeof window !== "undefined" ? localStorage.getItem("csrfToken") : null;
  const headers = new Headers(options.headers);
  if (csrfToken && /^\/api\//.test(url) && /^(POST|PUT|PATCH|DELETE)$/i.test(options.method ?? "")) {
    headers.set("X-CSRF-Token", csrfToken);
  }
  return fetch(url, { ...options, headers });
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
): Promise<any> {
  const headers: Record<string, string> = data ? { "Content-Type": "application/json" } : {};

  const res = await sessionFetch(url, {
    method,
    headers,
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res);
  
  // Handle empty responses (204 No Content, etc.)
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return null;
  }
  
  // Parse JSON for responses with content
  const contentType = res.headers.get('content-type');
  if (contentType && contentType.includes('application/json')) {
    const payload = await res.json();
    if (typeof window !== "undefined" && url.startsWith("/api/auth/") && typeof payload?.csrfToken === "string") {
      localStorage.setItem("csrfToken", payload.csrfToken);
    }
    return payload;
  }

  // API routes must return JSON (or empty). HTML 200 from a SPA fallback
  // must not be treated as a successful mutation/query.
  if (url.startsWith("/api")) {
    throw new Error(
      `${res.status}: Expected JSON from ${url}, got ${contentType || "unknown content-type"}`,
    );
  }
  
  // Default to returning text for non-JSON responses
  return await res.text();
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const res = await fetch(queryKey[0] as string, {
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
