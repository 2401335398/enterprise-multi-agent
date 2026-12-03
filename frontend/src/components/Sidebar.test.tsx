import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatSession } from "../types";
import { Sidebar } from "./Sidebar";

const sessions: ChatSession[] = [
  {
    id: "s1",
    backendSessionId: null,
    title: "产品战略",
    createdAt: 1,
    updatedAt: 3,
    messages: [{ id: "m1", role: "user", content: "分析市场机会", createdAt: 2 }],
  },
  {
    id: "s2",
    backendSessionId: null,
    title: "财务复盘",
    createdAt: 1,
    updatedAt: 2,
    messages: [{ id: "m2", role: "assistant", content: "毛利率改善", createdAt: 2 }],
  },
];

function renderSidebar() {
  return render(
    <Sidebar
      sessions={sessions}
      activeId="s1"
      open={false}
      disabled={false}
      onClose={vi.fn()}
      onSelect={vi.fn()}
      onCreate={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
}

describe("Sidebar search", () => {
  it("filters sessions by title and message content", () => {
    renderSidebar();

    fireEvent.change(screen.getByLabelText("搜索会话"), {
      target: { value: "毛利率" },
    });

    expect(screen.getByText("搜索结果 1")).toBeInTheDocument();
    expect(screen.getByText("财务复盘")).toBeInTheDocument();
    expect(screen.queryByText("产品战略")).not.toBeInTheDocument();
  });

  it("shows an empty state and allows clearing the query", () => {
    renderSidebar();

    fireEvent.change(screen.getByLabelText("搜索会话"), {
      target: { value: "不存在" },
    });

    expect(screen.getByText("没有匹配的会话")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("清空搜索"));

    expect(screen.getByText("产品战略")).toBeInTheDocument();
    expect(screen.getByText("最近会话")).toBeInTheDocument();
  });
});
