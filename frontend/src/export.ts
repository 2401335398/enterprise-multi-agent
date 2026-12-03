import { extractEvidenceSources } from "./sources";
import type { ChatSession, EvidenceSource } from "./types";

function formatTimestamp(timestamp: number): string {
  return new Date(timestamp).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatSources(sources: EvidenceSource[]): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];

  for (const source of sources) {
    if (seen.has(source.key)) continue;
    seen.add(source.key);

    const location = source.page != null ? `，第 ${source.page} 页` : "";
    lines.push(
      `- [${source.number}] ${source.fileName}${location}` +
        (source.taskId ? `（任务 ${source.taskId}）` : ""),
    );
  }

  return lines;
}

export function sessionToMarkdown(session: ChatSession): string {
  const lines: string[] = [
    `# ${session.title}`,
    "",
    `导出时间：${formatTimestamp(Date.now())}`,
    "",
  ];

  for (const message of session.messages) {
    if (message.role === "user") {
      lines.push("## 用户", "", message.content, "");
      continue;
    }

    if (message.role === "error") {
      lines.push("## 错误", "", `> ${message.content}`, "");
      continue;
    }

    lines.push("## 助手", "", message.content, "");

    const sources = message.response
      ? extractEvidenceSources(message.response)
      : [];

    if (sources.length > 0) {
      lines.push("### 参考来源", "", ...formatSources(sources), "");
    }

    if (message.response) {
      const { metrics, task_type } = message.response;
      lines.push(
        "### 运行信息",
        "",
        `- 任务类型：${task_type || "unknown"}`,
        `- 总耗时：${Math.round(metrics.latency_ms)} ms`,
        `- Token：${metrics.total_input_tokens + metrics.total_output_tokens}`,
        `- LLM 调用：${metrics.total_llm_calls}`,
        `- 工具调用：${metrics.total_tool_calls}`,
        "",
      );
    }
  }

  return `${lines.join("\n").trim()}\n`;
}

export function downloadSession(session: ChatSession): void {
  const markdown = sessionToMarkdown(session);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  const safeTitle =
    session.title.replace(/[\\/:*?"<>|]/g, "-").trim().slice(0, 60) ||
    "conversation";

  anchor.href = url;
  anchor.download = `${safeTitle}.md`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
