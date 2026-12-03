import { LogIn, LogOut, ShieldCheck, UserPlus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError } from "../api";
import type { AuthUser } from "../types";
import { Dialog } from "./Dialog";

type AuthMode = "login" | "register";

interface AccountDialogProps {
  open: boolean;
  user: AuthUser | null;
  onClose: () => void;
  onLogin: (email: string, password: string) => Promise<void>;
  onRegister: (
    email: string,
    password: string,
    displayName: string,
  ) => Promise<void>;
  onLogout: () => Promise<void>;
  onLogoutAll: () => Promise<void>;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) return "无法连接后端服务。";
  return error instanceof Error ? error.message : "操作失败，请稍后重试。";
}

export function AccountDialog({
  open,
  user,
  onClose,
  onLogin,
  onRegister,
  onLogout,
  onLogoutAll,
}: AccountDialogProps) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode("login");
    setEmail("");
    setPassword("");
    setDisplayName("");
    setError(null);
    setSubmitting(false);
  }, [open]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    setSubmitting(true);
    setError(null);

    try {
      if (mode === "login") {
        await onLogin(email.trim(), password);
      } else {
        await onRegister(email.trim(), password, displayName.trim());
      }
    } catch (submitError) {
      setError(errorMessage(submitError));
    } finally {
      setSubmitting(false);
    }
  }

  async function logout(allDevices: boolean) {
    if (
      allDevices &&
      !window.confirm("退出所有设备会撤销全部刷新令牌，并让其他设备上的登录失效。继续吗？")
    ) {
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      if (allDevices) await onLogoutAll();
      else await onLogout();
    } catch (logoutError) {
      setError(errorMessage(logoutError));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} labelId="account-title" onClose={onClose} className="account-dialog">
      <div className="dialog__header">
        <div>
          <span className="dialog__eyebrow">
            <ShieldCheck size={15} />
            账户
          </span>
          <h2 id="account-title">
            {user ? "账户信息" : mode === "login" ? "登录" : "注册"}
          </h2>
        </div>
        <button className="icon-button" type="button" onClick={onClose} aria-label="关闭账户窗口">
          <X size={19} />
        </button>
      </div>

      {user ? (
        <>
          <div className="account-summary">
            <span className="account-summary__avatar">
              {(user.display_name || user.email).slice(0, 1).toUpperCase()}
            </span>
            <div>
              <strong>{user.display_name || user.email}</strong>
              <small>{user.email}</small>
            </div>
          </div>

          <p className="field-help">
            Access Token 只保存在当前页面内存中；刷新令牌由 HttpOnly Cookie 管理。
          </p>

          {error && <p className="form-error" role="alert">{error}</p>}

          <div className="dialog__actions dialog__actions--stack">
            <button
              className="button button--secondary"
              type="button"
              onClick={() => void logout(false)}
              disabled={submitting}
            >
              <LogOut size={15} />
              退出登录
            </button>
            <button
              className="button button--danger"
              type="button"
              onClick={() => void logout(true)}
              disabled={submitting}
            >
              退出所有设备
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="auth-tabs" role="tablist" aria-label="登录或注册">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={mode === "login" ? "is-active" : ""}
              onClick={() => { setMode("login"); setError(null); }}
            >
              <LogIn size={15} />
              登录
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              className={mode === "register" ? "is-active" : ""}
              onClick={() => { setMode("register"); setError(null); }}
            >
              <UserPlus size={15} />
              注册
            </button>
          </div>

          <form className="auth-form" onSubmit={(event) => void submit(event)}>
            {mode === "register" && (
              <label className="field">
                <span className="field-label">显示名称（可选）</span>
                <input
                  className="text-input"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  maxLength={100}
                  autoComplete="nickname"
                />
              </label>
            )}

            <label className="field">
              <span className="field-label">邮箱</span>
              <input
                className="text-input"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
                required
                autoFocus
              />
            </label>

            <label className="field">
              <span className="field-label">密码</span>
              <input
                className="text-input"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                minLength={8}
                required
              />
            </label>

            {mode === "register" && (
              <p className="field-help">密码至少 8 位。demo 环境的注册开关由后端配置决定。</p>
            )}

            {error && <p className="form-error" role="alert">{error}</p>}

            <div className="dialog__actions">
              <button className="button button--secondary" type="button" onClick={onClose}>
                取消
              </button>
              <button className="button button--primary" type="submit" disabled={submitting}>
                {submitting ? "处理中..." : mode === "login" ? "登录" : "注册并登录"}
              </button>
            </div>
          </form>

          <p className="field-help">
            dev 模式也可以不登录，以本地身份使用。需要演示 API Key 时，请在“设置”里配置。
          </p>
        </>
      )}
    </Dialog>
  );
}
