import {
  ArrowDown,
  Bot,
  CheckCircle2,
  CircleOff,
  Download,
  LogIn,
  Menu,
  RefreshCw,
  Send,
  Settings,
  Square,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  AuthExpiredError,
  clearAuthTokens,
  getHealth,
  getMe,
  login,
  logout,
  logoutAll,
  refreshSession,
  registerAccount,
  sendChat,
} from "./api";
import { AccountDialog } from "./components/AccountDialog";
import { ChatMessageView } from "./components/ChatMessageView";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar } from "./components/Sidebar";
import { downloadSession } from "./export";
import {
  createSession,
  loadActiveSessionId,
  loadApiKey,
  loadSessions,
  requestSessionId,
  saveActiveSessionId,
  saveApiKey,
  saveSessions,
  sessionTitle,
  userStorageKey,
} from "./storage";
import type {
  AuthUser,
  ChatMessage,
  ChatSession,
  ConnectionState,
  RateLimitInfo,
} from "./types";

const SUGGESTIONS = [
  "总结企业知识库中的产品战略重点",
  "分析当前产品的市场机会与主要风险",
  "结合内部资料给出下一季度优先级建议",
];

const LOCAL_OWNER = "local";

interface PendingRequest {
  sessionId: string;
  controller: AbortController;
  startedAt: number;
}

interface RetryTarget {
  sessionId: string;
  text: string;
}

function initializeWorkspace(owner: string): { sessions: ChatSession[]; activeId: string } {
  const saved = loadSessions(owner);
  const sessions = saved.length > 0 ? saved : [createSession()];
  const preferred = loadActiveSessionId(owner);
  const activeId = sessions.some((session) => session.id === preferred)
    ? preferred!
    : sessions[0].id;
  return { sessions, activeId };
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [owner, setOwner] = useState(LOCAL_OWNER);

  const initial = useMemo(() => initializeWorkspace(LOCAL_OWNER), []);
  const [sessions, setSessions] = useState(initial.sessions);
  const [activeId, setActiveId] = useState(initial.activeId);
  const [draft, setDraft] = useState("");
  const [apiKey, setApiKey] = useState(loadApiKey);
  const [connection, setConnection] = useState<ConnectionState>({ status: "checking" });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [pending, setPending] = useState<PendingRequest | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [rateLimit, setRateLimit] = useState<RateLimitInfo | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [retryTarget, setRetryTarget] = useState<RetryTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  const messageEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const shouldStickToBottom = useRef(true);
  const inFlightRef = useRef(false);

  const activeSession = sessions.find((session) => session.id === activeId) ?? sessions[0];

  useEffect(() => saveSessions(sessions, owner), [sessions, owner]);
  useEffect(() => saveActiveSessionId(activeId, owner), [activeId, owner]);

  useEffect(() => {
    if (!shouldStickToBottom.current) return;
    messageEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [activeSession.messages, pending, activeId]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "0px";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
  }, [draft]);

  useEffect(() => {
    if (!pending) {
      setElapsedSeconds(0);
      return;
    }

    const update = () =>
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - pending.startedAt) / 1000)));

    update();
    const interval = window.setInterval(update, 1000);
    return () => window.clearInterval(interval);
  }, [pending]);

  useEffect(() => {
    if (!cooldownUntil) {
      setCooldownSeconds(0);
      return;
    }

    const update = () => {
      const remaining = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setCooldownSeconds(remaining);
      if (remaining === 0) setCooldownUntil(null);
    };

    update();
    const interval = window.setInterval(update, 500);
    return () => window.clearInterval(interval);
  }, [cooldownUntil]);

  useEffect(() => {
    function onScroll() {
      const distance =
        document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
      const nearBottom = distance < 140;
      shouldStickToBottom.current = nearBottom;
      setShowScrollToBottom(!nearBottom);
    }

    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const checkConnection = useCallback(async () => {
    setConnection({ status: "checking" });
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    try {
      const health = await getHealth(controller.signal);
      setConnection({ status: "online", mode: health.mode, redis: health.redis });
    } catch {
      setConnection({ status: "offline" });
    } finally {
      window.clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    void checkConnection();
    const interval = window.setInterval(() => void checkConnection(), 30_000);
    return () => window.clearInterval(interval);
  }, [checkConnection]);

  // Restore a login from the HttpOnly refresh cookie. Access tokens stay in memory.
  // The promise is shared so StrictMode's double-effect does not rotate the
  // refresh token twice.
  const restoreRef = useRef<Promise<AuthUser | null> | null>(null);
  useEffect(() => {
    let cancelled = false;

    if (!restoreRef.current) {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 5000);

      restoreRef.current = (async () => {
        try {
          await refreshSession(controller.signal);
          return await getMe(controller.signal);
        } catch {
          clearAuthTokens();
          return null;
        } finally {
          window.clearTimeout(timer);
        }
      })();
    }

    void restoreRef.current
      .then((me) => {
        if (cancelled || !me) return;
        const nextOwner = userStorageKey(me.id);
        const next = initializeWorkspace(nextOwner);
        setUser(me);
        setOwner(nextOwner);
        setSessions(next.sessions);
        setActiveId(next.activeId);
      })
      .finally(() => {
        if (!cancelled) setAuthReady(true);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  function switchWorkspace(nextOwner: string) {
    pending?.controller.abort();
    setPending(null);
    setOwner(nextOwner);
    const next = initializeWorkspace(nextOwner);
    setSessions(next.sessions);
    setActiveId(next.activeId);
    setDraft("");
    setRetryTarget(null);
    setRateLimit(null);
    setCooldownUntil(null);
    setShowScrollToBottom(false);
    shouldStickToBottom.current = true;
  }

  function clearLocalAuth() {
    clearAuthTokens();
    setUser(null);
    switchWorkspace(LOCAL_OWNER);
    setAccountOpen(false);
  }

  async function handleLogin(email: string, password: string) {
    const session = await login(email, password);
    setUser(session.user);
    switchWorkspace(userStorageKey(session.user.id));
    setAccountOpen(false);
    setNotice(null);
  }

  async function handleRegister(email: string, password: string, displayName: string) {
    await registerAccount(email, password, displayName);
    await handleLogin(email, password);
  }

  async function handleLogout() {
    try {
      await logout();
    } finally {
      clearLocalAuth();
    }
  }

  async function handleLogoutAll() {
    try {
      await logoutAll();
    } finally {
      clearLocalAuth();
    }
  }

  function handleAuthExpired() {
    clearLocalAuth();
    setNotice("登录已失效，请重新登录。");
    setAccountOpen(true);
  }

  function updateSession(id: string, updater: (session: ChatSession) => ChatSession) {
    setSessions((current) => current.map((session) => (session.id === id ? updater(session) : session)));
  }

  function createNewSession() {
    if (pending) return;
    const session = createSession();
    setSessions((current) => [session, ...current]);
    setActiveId(session.id);
    setDraft("");
    setRetryTarget(null);
    setSidebarOpen(false);
    shouldStickToBottom.current = true;
    textareaRef.current?.focus();
  }

  function deleteSession(id: string) {
    if (pending || !window.confirm("删除这个本地会话记录？")) return;
    const remaining = sessions.filter((session) => session.id !== id);
    const next = remaining.length > 0 ? remaining : [createSession()];
    setSessions(next);
    if (activeId === id) {
      shouldStickToBottom.current = true;
      setShowScrollToBottom(false);
      setActiveId(next[0].id);
    }
    if (retryTarget?.sessionId === id) setRetryTarget(null);
  }

  async function submitMessage(
    text = draft,
    options?: { appendUserMessage?: boolean; sessionId?: string },
  ) {
    const message = text.trim();
    if (!message || pending || inFlightRef.current || !activeSession) return;
    if (cooldownUntil && Date.now() < cooldownUntil) return;

    const targetId = options?.sessionId ?? activeSession.id;
    const targetSession = sessions.find((session) => session.id === targetId);
    if (!targetSession) return;

    inFlightRef.current = true;

    if (options?.appendUserMessage !== false) {
      const userMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: message,
        createdAt: Date.now(),
      };

      updateSession(targetId, (session) => ({
        ...session,
        title: session.messages.length === 0 ? sessionTitle(message) : session.title,
        updatedAt: Date.now(),
        messages: [...session.messages, userMessage],
      }));
      setDraft("");
    }

    setRetryTarget(null);
    setNotice(null);
    shouldStickToBottom.current = true;

    const controller = new AbortController();
    setPending({ sessionId: targetId, controller, startedAt: Date.now() });

    try {
      const result = await sendChat(
        message,
        requestSessionId(targetSession),
        apiKey,
        controller.signal,
      );
      setRateLimit(result.rateLimit.limit == null ? null : result.rateLimit);
      const assistantMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: result.response.answer || "本次执行没有返回文本答案。",
        createdAt: Date.now(),
        response: result.response,
      };

      updateSession(targetId, (session) => ({
        ...session,
        backendSessionId: result.response.session_id,
        updatedAt: Date.now(),
        messages: [...session.messages, assistantMessage],
      }));
    } catch (error) {
      if (error instanceof AuthExpiredError) {
        handleAuthExpired();
        return;
      }

      const aborted = error instanceof DOMException && error.name === "AbortError";
      const content = aborted
        ? "已停止等待。后端任务可能仍在执行，请避免立即重复提交。"
        : formatError(error);
      const errorMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: "error",
        content,
        createdAt: Date.now(),
      };

      setRetryTarget({ sessionId: targetId, text: message });

      if (!aborted && error instanceof ApiError && error.retryAfter) {
        const seconds = Number(error.retryAfter);
        if (Number.isFinite(seconds) && seconds > 0) {
          setRateLimit(null);
          setCooldownUntil(Date.now() + seconds * 1000);
        }
      }

      updateSession(targetId, (session) => ({
        ...session,
        updatedAt: Date.now(),
        messages: [...session.messages, errorMessage],
      }));
    } finally {
      inFlightRef.current = false;
      setPending(null);
    }
  }

  function retryLastMessage() {
    if (!retryTarget) return;
    const { sessionId, text } = retryTarget;

    // Replace the failed turn instead of leaving the error between the
    // original user message and the retried answer.
    updateSession(sessionId, (session) => {
      const last = session.messages[session.messages.length - 1];
      return last?.role === "error"
        ? { ...session, messages: session.messages.slice(0, -1) }
        : session;
    });

    void submitMessage(text, { appendUserMessage: false, sessionId });
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submitMessage();
    }
  }

  function handleSaveApiKey(value: string) {
    saveApiKey(value);
    setApiKey(value.trim());
    setSettingsOpen(false);
  }

  function scrollToBottom() {
    shouldStickToBottom.current = true;
    setShowScrollToBottom(false);
    messageEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }

  function exportConversation() {
    if (activeSession.messages.length === 0) return;
    downloadSession(activeSession);
  }

  if (!authReady) {
    return (
      <div className="boot-screen">
        <div className="brand-mark" aria-hidden="true">EI</div>
        <p>正在恢复会话...</p>
      </div>
    );
  }

  const isCurrentPending = pending?.sessionId === activeSession.id;
  const authLabel = user
    ? `已登录 · ${user.display_name || user.email}`
    : apiKey
      ? "API Key 已设置"
      : "本地模式 · 未登录";

  return (
    <div className="app-shell">
      <Sidebar
        key={owner}
        sessions={sessions}
        activeId={activeSession.id}
        open={sidebarOpen}
        disabled={Boolean(pending)}
        onClose={() => setSidebarOpen(false)}
        onSelect={(id) => {
          shouldStickToBottom.current = true;
          setShowScrollToBottom(false);
          setActiveId(id);
          setSidebarOpen(false);
        }}
        onCreate={createNewSession}
        onDelete={deleteSession}
      />
      {sidebarOpen && <button className="sidebar-scrim" onClick={() => setSidebarOpen(false)} aria-label="关闭会话列表" />}

      <main className="workspace">
        <header className="topbar">
          <button className="icon-button mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="打开会话列表">
            <Menu size={20} />
          </button>
          <div className="topbar__title">
            <h1>{activeSession.title}</h1>
            {activeSession.backendSessionId && <span title={activeSession.backendSessionId}>会话已连接</span>}
          </div>
          <div className="topbar__actions">
            <ConnectionBadge state={connection} onRefresh={checkConnection} />
            <button
              className="icon-button"
              onClick={exportConversation}
              disabled={activeSession.messages.length === 0}
              aria-label="导出会话"
              title="导出会话为 Markdown"
            >
              <Download size={18} />
            </button>
            <button
              className="account-button"
              onClick={() => setAccountOpen(true)}
              aria-label={user ? "账户设置" : "登录"}
              title={user ? user.email : "登录或注册"}
            >
              {user ? (
                <>
                  <span className="account-button__avatar">
                    {(user.display_name || user.email).slice(0, 1).toUpperCase()}
                  </span>
                  <span className="account-button__label">{user.display_name || user.email}</span>
                </>
              ) : (
                <>
                  <LogIn size={16} />
                  <span className="account-button__label">登录</span>
                </>
              )}
            </button>
            <button className="icon-button" onClick={() => setSettingsOpen(true)} aria-label="连接设置" title="连接设置">
              <Settings size={19} />
            </button>
          </div>
        </header>

        {notice && (
          <div className="notice" role="status">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)}>关闭</button>
          </div>
        )}

        <section className={`conversation ${activeSession.messages.length === 0 ? "conversation--empty" : ""}`}>
          {activeSession.messages.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state__icon"><Bot size={28} /></div>
              <h2>企业智能分析</h2>
              <p>内部知识、外部研究与综合决策</p>
              <div className="suggestion-list">
                {SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion}
                    onClick={() => void submitMessage(suggestion)}
                    disabled={Boolean(pending) || cooldownSeconds > 0}
                  >
                    <span>{suggestion}</span><Send size={15} />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="message-list" role="log" aria-live="polite" aria-relevant="additions">
              {activeSession.messages.map((message, index) => {
                const canRetry =
                  message.role === "error" &&
                  index === activeSession.messages.length - 1 &&
                  retryTarget?.sessionId === activeSession.id &&
                  !pending &&
                  cooldownSeconds === 0;

                return (
                  <ChatMessageView
                    message={message}
                    key={message.id}
                    onRetry={canRetry ? retryLastMessage : undefined}
                  />
                );
              })}
              {isCurrentPending && (
                <div className="working-state" role="status">
                  <span className="working-state__pulse" />
                  <div>
                    <strong>正在协调 Agent</strong>
                    <small>
                      规划、检索和分析可能需要一些时间
                      {elapsedSeconds > 0 ? ` · 已等待 ${elapsedSeconds} 秒` : ""}
                    </small>
                  </div>
                </div>
              )}
              <div ref={messageEndRef} />
            </div>
          )}
        </section>

        {showScrollToBottom && (
          <button className="scroll-to-bottom" onClick={scrollToBottom} type="button">
            <ArrowDown size={15} />
            最新消息
          </button>
        )}

        <footer className="composer-wrap">
          <div className="composer">
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="输入需要检索或分析的问题..."
              rows={1}
              disabled={Boolean(pending)}
              aria-label="消息"
            />
            {pending ? (
              <button className="send-button send-button--stop" onClick={() => pending.controller.abort()} aria-label="停止等待" title="停止等待">
                <Square size={16} fill="currentColor" />
              </button>
            ) : (
              <button
                className="send-button"
                onClick={() => void submitMessage()}
                disabled={!draft.trim() || cooldownSeconds > 0}
                aria-label="发送消息"
                title={cooldownSeconds > 0 ? `${cooldownSeconds} 秒后可重试` : "发送"}
              >
                <Send size={18} />
              </button>
            )}
          </div>
          <div className="composer-meta">
            <span>{authLabel}</span>
            {cooldownSeconds > 0 ? (
              <span className="rate-limit-hint">限流冷却中 · {cooldownSeconds}s 后可重试</span>
            ) : rateLimit?.limit != null ? (
              <span>当前窗口剩余 {rateLimit.remaining ?? "?"} / {rateLimit.limit} 次</span>
            ) : null}
          </div>
        </footer>
      </main>

      <SettingsDialog
        open={settingsOpen}
        apiKey={apiKey}
        connection={connection}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveApiKey}
      />
      <AccountDialog
        open={accountOpen}
        user={user}
        onClose={() => setAccountOpen(false)}
        onLogin={handleLogin}
        onRegister={handleRegister}
        onLogout={handleLogout}
        onLogoutAll={handleLogoutAll}
      />
    </div>
  );
}

function ConnectionBadge({ state, onRefresh }: { state: ConnectionState; onRefresh: () => Promise<void> }) {
  if (state.status === "checking") {
    return <span className="connection-badge"><RefreshCw size={14} className="spin" />连接中</span>;
  }

  const redis = state.status === "online" && state.redis ? ` · Redis ${state.redis}` : "";

  return (
    <button
      className={`connection-badge connection-badge--${state.status}`}
      onClick={() => void onRefresh()}
      title={`重新检查连接${redis}`}
      aria-label={`后端${state.status === "online" ? "在线" : "离线"}${redis}`}
    >
      {state.status === "online" ? <CheckCircle2 size={14} /> : <CircleOff size={14} />}
      {state.status === "online" ? `${state.mode} · 在线` : "后端离线"}
    </button>
  );
}

function formatError(error: unknown): string {
  if (error instanceof ApiError) {
    const retry = error.retryAfter ? ` 请在 ${error.retryAfter} 秒后重试。` : "";
    return `${error.message}${retry}`;
  }
  if (error instanceof TypeError) return "无法连接后端服务，请检查服务是否已启动。";
  return error instanceof Error ? error.message : "请求失败，请稍后重试。";
}
