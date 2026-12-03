import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  AuthExpiredError,
  clearAuthTokens,
  getHealth,
  hasAccessToken,
  login,
  logoutAll,
  registerAccount,
  sendChat,
  setAccessToken,
} from "./api";
import type { ChatResponse } from "./types";

const response: ChatResponse = {
  session_id: "alice:s1",
  answer: "answer",
  task_type: "simple",
  tasks: [],
  trace: [],
  structured_trace: [],
  errors: [],
  metrics: {
    workflow_id: "w1",
    latency_ms: 10,
    total_retries: 0,
    total_llm_calls: 1,
    total_input_tokens: 10,
    total_output_tokens: 5,
    total_tool_calls: 0,
    memory_extractor_calls: 0,
    memory_consolidator_calls: 0,
    memory_fast_path_skips: 1,
    estimated_cost_usd: 0,
  },
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("API client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAuthTokens();
  });

  it("reads backend health including Redis state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ status: "ok", mode: "dev", redis: "ok" }),
      ),
    );

    await expect(getHealth()).resolves.toEqual({
      status: "ok",
      mode: "dev",
      redis: "ok",
    });
  });

  it("sends the session and API key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(response));
    vi.stubGlobal("fetch", fetchMock);

    await sendChat("hello", "alice:s1", "secret", new AbortController().signal);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chat",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "X-API-Key": "secret" }),
        body: JSON.stringify({ message: "hello", session_id: "alice:s1" }),
      }),
    );
  });

  it("prefers the JWT over an API key", async () => {
    setAccessToken("access-token");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(response));
    vi.stubGlobal("fetch", fetchMock);

    await sendChat("hello", null, "secret", new AbortController().signal);

    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers.Authorization).toBe("Bearer access-token");
    expect(headers["X-API-Key"]).toBeUndefined();
  });

  it("returns rate-limit metadata with a chat response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(response, 200, {
          "X-RateLimit-Limit": "10",
          "X-RateLimit-Remaining": "7",
        }),
      ),
    );

    const result = await sendChat(
      "hello",
      "alice:s1",
      "",
      new AbortController().signal,
    );

    expect(result.response).toEqual(response);
    expect(result.rateLimit).toEqual({ limit: 10, remaining: 7, retryAfterSeconds: undefined });
  });

  it("refreshes an expired JWT and retries chat exactly once", async () => {
    setAccessToken("expired-token");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ detail: "expired" }, 401))
      .mockResolvedValueOnce(
        jsonResponse({ access_token: "new-token", token_type: "bearer", expires_in: 900 }),
      )
      .mockResolvedValueOnce(jsonResponse(response));
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendChat(
      "hello",
      "alice:s1",
      "",
      new AbortController().signal,
    );

    expect(result.response.answer).toBe("answer");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/auth/refresh");
    expect(fetchMock.mock.calls[1][1]).toEqual(
      expect.objectContaining({ credentials: "include", method: "POST" }),
    );
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe("Bearer new-token");
  });

  it("reports an expired login when the retried request still returns 401", async () => {
    setAccessToken("expired-token");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ detail: "expired" }, 401))
        .mockResolvedValueOnce(
          jsonResponse({ access_token: "new-token", token_type: "bearer", expires_in: 900 }),
        )
        .mockResolvedValueOnce(jsonResponse({ detail: "expired" }, 401)),
    );

    await expect(
      sendChat("hello", null, "", new AbortController().signal),
    ).rejects.toBeInstanceOf(AuthExpiredError);
  });

  it("maps unauthorized responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ detail: "invalid" }, 401)),
    );

    await expect(getHealth()).rejects.toMatchObject({
      status: 401,
      message: "API Key 缺失或无效，请检查连接设置。",
    } satisfies Partial<ApiError>);
  });

  it("surfaces auth-specific login and registration errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ detail: "invalid" }, 401))
        .mockResolvedValueOnce(jsonResponse({ detail: "taken" }, 409)),
    );

    await expect(login("alice@example.com", "password1")).rejects.toMatchObject({
      message: "邮箱或密码错误，或登录状态已失效。",
    });
    await expect(
      registerAccount("alice@example.com", "password1", "Alice"),
    ).rejects.toMatchObject({ message: "该邮箱已注册。" });
  });

  it("refreshes before logout-all when the access token expired", async () => {
    setAccessToken("expired-token");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        jsonResponse({ access_token: "new-token", token_type: "bearer", expires_in: 900 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await logoutAll();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/auth/refresh");
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe("Bearer new-token");
    expect(hasAccessToken()).toBe(false);
  });

  it("keeps Retry-After on rate-limit errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ detail: "请求过于频繁。" }, 429, { "Retry-After": "30" }),
      ),
    );

    await expect(
      sendChat("hello", null, "", new AbortController().signal),
    ).rejects.toMatchObject({
      status: 429,
      retryAfter: "30",
      message: "请求过于频繁。",
    });
  });
});
