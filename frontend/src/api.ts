import type {
  AuthSession,
  AuthUser,
  ChatResponse,
  ChatResult,
  HealthResponse,
  RateLimitInfo,
  RefreshSession,
} from "./types";

const API_BASE = (import.meta.env.VITE_API_BASE ?? "").replace(/\/$/, "");

type ErrorContext = "chat" | "auth" | "health";

let accessToken: string | null = null;
let refreshToken: string | null = null;

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryAfter?: string,
    public readonly rateLimit?: RateLimitInfo,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class AuthExpiredError extends Error {
  constructor() {
    super("登录已失效，请重新登录。");
    this.name = "AuthExpiredError";
  }
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function clearAuthTokens(): void {
  accessToken = null;
  refreshToken = null;
}

export function hasAccessToken(): boolean {
  return Boolean(accessToken);
}

function readRateLimit(headers: Headers): RateLimitInfo {
  const limit = Number(headers.get("X-RateLimit-Limit"));
  const remaining = Number(headers.get("X-RateLimit-Remaining"));
  const retryAfterSeconds = Number(headers.get("Retry-After"));

  return {
    limit: Number.isFinite(limit) && headers.has("X-RateLimit-Limit") ? limit : undefined,
    remaining:
      Number.isFinite(remaining) && headers.has("X-RateLimit-Remaining")
        ? remaining
        : undefined,
    retryAfterSeconds:
      Number.isFinite(retryAfterSeconds) && headers.has("Retry-After")
        ? retryAfterSeconds
        : undefined,
  };
}

function authMessage(status: number, detail: string): string {
  if (status === 401) return "邮箱或密码错误，或登录状态已失效。";
  if (status === 409) return "该邮箱已注册。";
  if (status === 403) {
    return detail === "Registration is disabled." || detail === "当前环境已关闭注册。"
      ? "当前环境已关闭注册。"
      : "当前账户不可用。";
  }
  return detail || "认证失败，请稍后重试。";
}

async function parseError(
  response: Response,
  context: ErrorContext,
): Promise<ApiError> {
  let detail = "请求失败";

  try {
    const body = (await response.json()) as { detail?: unknown };
    if (typeof body.detail === "string") detail = body.detail;
    else if (Array.isArray(body.detail)) detail = "请检查输入内容。";
  } catch {
    // Keep the generic error for non-JSON responses.
  }

  const retryAfter = response.headers.get("Retry-After") ?? undefined;
  const rateLimit = readRateLimit(response.headers);

  if (context === "auth") {
    return new ApiError(
      authMessage(response.status, detail),
      response.status,
      retryAfter,
      rateLimit,
    );
  }

  if (response.status === 401) {
    return new ApiError(
      "API Key 缺失或无效，请检查连接设置。",
      response.status,
      retryAfter,
      rateLimit,
    );
  }

  if (response.status === 429) {
    return new ApiError(
      detail || "请求过于频繁，请稍后重试。",
      response.status,
      retryAfter,
      rateLimit,
    );
  }

  if (response.status === 504) {
    return new ApiError(
      "任务执行超时，请缩小问题范围后重试。",
      response.status,
      retryAfter,
      rateLimit,
    );
  }

  return new ApiError(
    `${detail}（HTTP ${response.status}）`,
    response.status,
    retryAfter,
    rateLimit,
  );
}

function bearerHeaders(): Record<string, string> {
  return accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
}

export async function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const response = await fetch(`${API_BASE}/health`, { signal });
  if (!response.ok) throw await parseError(response, "health");
  return response.json() as Promise<HealthResponse>;
}

// ============================================================
// Authentication
// ============================================================

export async function login(
  email: string,
  password: string,
): Promise<AuthSession> {
  const response = await fetch(`${API_BASE}/api/auth/login`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });

  if (!response.ok) throw await parseError(response, "auth");

  const session = (await response.json()) as AuthSession;
  accessToken = session.access_token;
  // Cookie delivery omits the refresh token from the body; do not keep a
  // token from a previous login around.
  refreshToken = session.refresh_token ?? null;
  return session;
}

export async function registerAccount(
  email: string,
  password: string,
  displayName?: string,
): Promise<AuthUser> {
  const response = await fetch(`${API_BASE}/api/auth/register`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password,
      display_name: displayName?.trim() || null,
    }),
  });

  if (!response.ok) throw await parseError(response, "auth");
  return response.json() as Promise<AuthUser>;
}

export async function refreshSession(
  signal?: AbortSignal,
): Promise<RefreshSession> {
  const response = await fetch(`${API_BASE}/api/auth/refresh`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(refreshToken ? { refresh_token: refreshToken } : {}),
    signal,
  });

  if (!response.ok) {
    // Only an authentication failure invalidates the local login. A 5xx or
    // network problem should stay retryable without forcing a re-login.
    if (response.status === 401) clearAuthTokens();
    throw await parseError(response, "auth");
  }

  const session = (await response.json()) as RefreshSession;
  accessToken = session.access_token;
  refreshToken = session.refresh_token ?? null;
  return session;
}

export async function getMe(signal?: AbortSignal): Promise<AuthUser> {
  if (!accessToken) throw new AuthExpiredError();

  const response = await fetch(`${API_BASE}/api/auth/me`, {
    headers: bearerHeaders(),
    signal,
  });

  if (!response.ok) throw await parseError(response, "auth");
  return response.json() as Promise<AuthUser>;
}

export async function logout(): Promise<void> {
  try {
    await fetch(`${API_BASE}/api/auth/logout`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(refreshToken ? { refresh_token: refreshToken } : {}),
    });
  } finally {
    clearAuthTokens();
  }
}

export async function logoutAll(): Promise<void> {
  try {
    if (!accessToken) return;

    let response = await fetch(`${API_BASE}/api/auth/logout-all`, {
      method: "POST",
      credentials: "include",
      headers: bearerHeaders(),
    });

    // The access token may have expired while the tab was open. Refresh once
    // so "log out everywhere" really reaches the server.
    if (response.status === 401) {
      try {
        await refreshSession();
      } catch {
        return;
      }

      response = await fetch(`${API_BASE}/api/auth/logout-all`, {
        method: "POST",
        credentials: "include",
        headers: bearerHeaders(),
      });
    }

    if (!response.ok && response.status !== 401) {
      throw await parseError(response, "auth");
    }
  } finally {
    clearAuthTokens();
  }
}

// ============================================================
// Chat
// ============================================================

function chatHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  else if (apiKey.trim()) headers["X-API-Key"] = apiKey.trim();

  return headers;
}

function fetchChat(
  message: string,
  sessionId: string | null,
  apiKey: string,
  signal: AbortSignal,
): Promise<Response> {
  return fetch(`${API_BASE}/api/chat`, {
    method: "POST",
    headers: chatHeaders(apiKey),
    body: JSON.stringify({ message, session_id: sessionId }),
    signal,
  });
}

export async function sendChat(
  message: string,
  sessionId: string | null,
  apiKey: string,
  signal: AbortSignal,
): Promise<ChatResult> {
  let response = await fetchChat(message, sessionId, apiKey, signal);

  // Access token 过期时只刷新并重放一次，避免无限重试。
  if (response.status === 401 && accessToken) {
    try {
      await refreshSession(signal);
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof ApiError && error.status === 401) {
        throw new AuthExpiredError();
      }
      throw error;
    }

    response = await fetchChat(message, sessionId, apiKey, signal);

    if (response.status === 401) {
      clearAuthTokens();
      throw new AuthExpiredError();
    }
  }

  if (!response.ok) throw await parseError(response, "chat");

  return {
    response: (await response.json()) as ChatResponse,
    rateLimit: readRateLimit(response.headers),
  };
}
