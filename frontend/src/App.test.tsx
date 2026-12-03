import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { clearAuthTokens } from "./api";
import type { AuthUser, ChatResponse } from "./types";

const user: AuthUser = {
  id: "u1",
  email: "alice@example.com",
  display_name: "Alice",
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
};

const chatResponse: ChatResponse = {
  session_id: "alice:s1",
  answer: "这是测试回答。",
  task_type: "simple",
  tasks: [],
  trace: [],
  structured_trace: [],
  errors: [],
  metrics: {
    workflow_id: "w1",
    latency_ms: 12,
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

describe("App integration", () => {
  beforeEach(() => {
    clearAuthTokens();
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("logs in, sends a chat, and shows rate-limit metadata", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/health") {
        return jsonResponse({ status: "ok", mode: "dev", redis: "ok" });
      }
      if (url === "/api/auth/refresh") {
        return jsonResponse({ detail: "no cookie" }, 401);
      }
      if (url === "/api/auth/login") {
        return jsonResponse({
          access_token: "access-token",
          token_type: "bearer",
          expires_in: 900,
          user,
        });
      }
      if (url === "/api/chat") {
        return jsonResponse(chatResponse, 200, {
          "X-RateLimit-Limit": "10",
          "X-RateLimit-Remaining": "9",
        });
      }
      return jsonResponse({ detail: "not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "登录" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("邮箱"), {
      target: { value: "alice@example.com" },
    });
    fireEvent.change(within(dialog).getByLabelText("密码"), {
      target: { value: "password1" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "登录" }));

    await screen.findByRole("button", { name: "账户设置" });

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "你好" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    expect(await screen.findByText("这是测试回答。")).toBeInTheDocument();
    expect(await screen.findByText("当前窗口剩余 9 / 10 次")).toBeInTheDocument();
  });

  it("keeps anonymous and per-user session workspaces separate", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/health") {
        return jsonResponse({ status: "ok", mode: "dev", redis: "disabled" });
      }
      if (url === "/api/auth/refresh") {
        return jsonResponse({ detail: "no cookie" }, 401);
      }
      if (url === "/api/auth/login") {
        return jsonResponse({
          access_token: "access-token",
          token_type: "bearer",
          expires_in: 900,
          user,
        });
      }
      if (url === "/api/auth/logout") {
        return new Response(null, { status: 204 });
      }
      if (url === "/api/chat") {
        return jsonResponse(chatResponse, 200);
      }
      return jsonResponse({ detail: "not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await screen.findByRole("button", { name: "登录" });

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "匿名消息" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    expect(await screen.findByText("这是测试回答。")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("邮箱"), {
      target: { value: "alice@example.com" },
    });
    fireEvent.change(within(dialog).getByLabelText("密码"), {
      target: { value: "password1" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "登录" }));
    await screen.findByRole("button", { name: "账户设置" });

    expect(screen.queryByText("匿名消息")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "账户设置" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "退出登录",
      }),
    );

    await screen.findByRole("button", { name: "登录" });
    const log = await screen.findByRole("log");
    expect(within(log).getByText("匿名消息")).toBeInTheDocument();
  });

  it("clears the login and asks to sign in again when refresh cannot recover", async () => {
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/health") {
        return jsonResponse({ status: "ok", mode: "dev", redis: "disabled" });
      }
      if (url === "/api/auth/refresh") {
        refreshCalls += 1;
        if (refreshCalls === 1) return jsonResponse({ detail: "no cookie" }, 401);
        return jsonResponse({
          access_token: "new-token",
          token_type: "bearer",
          expires_in: 900,
        });
      }
      if (url === "/api/auth/login") {
        return jsonResponse({
          access_token: "access-token",
          token_type: "bearer",
          expires_in: 900,
          user,
        });
      }
      if (url === "/api/chat") {
        return jsonResponse({ detail: "expired" }, 401);
      }
      return jsonResponse({ detail: "not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "登录" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("邮箱"), {
      target: { value: "alice@example.com" },
    });
    fireEvent.change(within(dialog).getByLabelText("密码"), {
      target: { value: "password1" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "登录" }));
    await screen.findByRole("button", { name: "账户设置" });

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "你好" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    expect(await screen.findByText("登录已失效，请重新登录。")).toBeInTheDocument();
    const accountDialog = await screen.findByRole("dialog");
    expect(
      within(accountDialog).getByRole("button", { name: "登录" }),
    ).toBeInTheDocument();
    expect(refreshCalls).toBe(2);
  });

  it("starts a cooldown from Retry-After and blocks retry until it expires", async () => {
    let chatCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/health") {
        return jsonResponse({ status: "ok", mode: "dev", redis: "ok" });
      }
      if (url === "/api/auth/refresh") {
        return jsonResponse({ detail: "no cookie" }, 401);
      }
      if (url === "/api/chat") {
        chatCalls += 1;
        return jsonResponse({ detail: "请求过于频繁，请稍后重试。" }, 429, {
          "Retry-After": "1",
        });
      }
      return jsonResponse({ detail: "not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await screen.findByRole("button", { name: "登录" });

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "触发限流" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    expect(await screen.findByText(/请求过于频繁，请稍后重试/)).toBeInTheDocument();
    expect(await screen.findByText(/限流冷却中/)).toBeInTheDocument();

    // Retry is withheld while the Retry-After countdown is active.
    expect(screen.queryByRole("button", { name: "重试上一条" })).not.toBeInTheDocument();
    expect(chatCalls).toBe(1);

    const retry = await screen.findByRole(
      "button",
      { name: "重试上一条" },
      { timeout: 3000 },
    );
    fireEvent.click(retry);
    await waitFor(() => expect(chatCalls).toBe(2));
  });
});
