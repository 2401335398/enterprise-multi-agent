import { Database, KeyRound, Server, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { ConnectionState } from "../types";
import { Dialog } from "./Dialog";

interface SettingsDialogProps {
  open: boolean;
  apiKey: string;
  connection: ConnectionState;
  onClose: () => void;
  onSave: (value: string) => void;
}

function redisLabel(state: ConnectionState): string {
  if (state.status === "checking") return "检查中";
  if (state.status === "offline") return "后端离线";
  if (state.redis === "ok") return "ok（缓存与共享限流可用）";
  if (state.redis === "unavailable") return "unavailable（降级为进程内限流）";
  if (state.redis === "disabled") return "disabled（未配置 REDIS_URL）";
  return "未知";
}

export function SettingsDialog({
  open,
  apiKey,
  connection,
  onClose,
  onSave,
}: SettingsDialogProps) {
  const [value, setValue] = useState(apiKey);

  useEffect(() => setValue(apiKey), [apiKey, open]);

  return (
    <Dialog open={open} labelId="settings-title" onClose={onClose}>
      <div className="dialog__header">
        <div>
          <span className="dialog__eyebrow"><KeyRound size={15} />连接</span>
          <h2 id="settings-title">连接设置</h2>
        </div>
        <button className="icon-button" type="button" onClick={onClose} aria-label="关闭设置">
          <X size={19} />
        </button>
      </div>

      <section className="settings-section" aria-label="服务状态">
        <h3><Server size={15} />服务状态</h3>
        <dl className="status-list">
          <div>
            <dt>运行模式</dt>
            <dd>{connection.status === "online" ? connection.mode : "未知"}</dd>
          </div>
          <div>
            <dt><Database size={14} />Redis</dt>
            <dd>{redisLabel(connection)}</dd>
          </div>
        </dl>
      </section>

      <form
        className="settings-section"
        onSubmit={(event) => {
          event.preventDefault();
          onSave(value);
        }}
      >
        <h3><KeyRound size={15} />演示 API Key</h3>
        <label className="field-label" htmlFor="api-key">Demo API Key</label>
        <input
          id="api-key"
          className="text-input"
          type="password"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="dev 模式可留空"
          autoComplete="off"
          autoFocus
        />
        <p className="field-help">
          已登录用户优先使用 JWT；未登录时才会发送这个 API Key。
          凭据仅保存在当前浏览器标签页会话中。
        </p>
        <div className="dialog__actions">
          <button className="button button--secondary" type="button" onClick={onClose}>取消</button>
          <button className="button button--primary" type="submit">保存</button>
        </div>
      </form>
    </Dialog>
  );
}
