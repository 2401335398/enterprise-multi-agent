import type { ChatSession } from "./types";

const SESSION_KEY = "enterprise-agent.sessions.v1";
const ACTIVE_KEY = "enterprise-agent.active-session.v1";
const API_KEY = "enterprise-agent.api-key.v1";
const LOCAL_OWNER = "local";

export function userStorageKey(userId: string | null): string {
  return userId ? `user:${userId}` : LOCAL_OWNER;
}

function scopedKey(base: string, owner: string): string {
  return `${base}:${owner}`;
}

/**
 * 旧版本只有一个全局 key。首次读取 local 空间时，
 * 把旧数据迁到 local 命名空间，避免用户升级后丢失本地会话。
 */
function migrateLegacyLocal(owner: string): void {
  if (owner !== LOCAL_OWNER) return;

  const scopedSessions = scopedKey(SESSION_KEY, owner);
  if (localStorage.getItem(scopedSessions) === null) {
    const legacy = localStorage.getItem(SESSION_KEY);
    if (legacy !== null) {
      localStorage.setItem(scopedSessions, legacy);
      localStorage.removeItem(SESSION_KEY);
    }
  }

  const scopedActive = scopedKey(ACTIVE_KEY, owner);
  if (localStorage.getItem(scopedActive) === null) {
    const legacy = localStorage.getItem(ACTIVE_KEY);
    if (legacy !== null) {
      localStorage.setItem(scopedActive, legacy);
      localStorage.removeItem(ACTIVE_KEY);
    }
  }
}

export function createSession(): ChatSession {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    backendSessionId: null,
    title: "新会话",
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

export function loadSessions(owner: string = LOCAL_OWNER): ChatSession[] {
  try {
    migrateLegacyLocal(owner);
    const raw = localStorage.getItem(scopedKey(SESSION_KEY, owner));
    if (!raw) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];

    return value.filter(
      (item): item is ChatSession =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as ChatSession).id === "string" &&
        Array.isArray((item as ChatSession).messages),
    );
  } catch {
    return [];
  }
}

export function saveSessions(sessions: ChatSession[], owner: string = LOCAL_OWNER): void {
  const storageKey = scopedKey(SESSION_KEY, owner);
  const compact = (items: ChatSession[]): ChatSession[] =>
    items.map((session) => ({
      ...session,
      messages: session.messages.map((message) => ({
        id: message.id,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
      })),
    }));

  const candidates = [
    sessions.slice(0, 20),
    sessions.slice(0, 5),
    compact(sessions.slice(0, 20)),
    compact(sessions.slice(0, 5)),
  ];

  for (const candidate of candidates) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(candidate));
      return;
    } catch {
      // Try a smaller or trace-free representation next.
    }
  }
}

export function requestSessionId(session: ChatSession): string {
  return session.backendSessionId ?? session.id;
}

export function loadActiveSessionId(owner: string = LOCAL_OWNER): string | null {
  migrateLegacyLocal(owner);
  return localStorage.getItem(scopedKey(ACTIVE_KEY, owner));
}

export function saveActiveSessionId(id: string, owner: string = LOCAL_OWNER): void {
  localStorage.setItem(scopedKey(ACTIVE_KEY, owner), id);
}

export function loadApiKey(): string {
  return sessionStorage.getItem(API_KEY) ?? "";
}

export function saveApiKey(value: string): void {
  if (value.trim()) sessionStorage.setItem(API_KEY, value.trim());
  else sessionStorage.removeItem(API_KEY);
}

export function sessionTitle(message: string): string {
  const normalized = message.replace(/\s+/g, " ").trim();
  return normalized.length > 28 ? `${normalized.slice(0, 28)}...` : normalized;
}
