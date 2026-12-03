import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadSession, sessionToMarkdown } from "./export";
import type { ChatResponse, ChatSession } from "./types";

function chatResponse(answer: string): ChatResponse {
  return {
    session_id: "alice:s1",
    answer,
    task_type: "knowledge",
    trace: [],
    structured_trace: [],
    errors: [],
    metrics: {
      workflow_id: "w1",
      latency_ms: 123,
      total_retries: 0,
      total_llm_calls: 2,
      total_input_tokens: 10,
      total_output_tokens: 5,
      total_tool_calls: 1,
      memory_extractor_calls: 0,
      memory_consolidator_calls: 0,
      memory_fast_path_skips: 1,
      estimated_cost_usd: 0,
    },
    tasks: [
      {
        id: "T1",
        status: "completed",
        agent: "knowledge",
        tool_results: [
          {
            tool: "document_search",
            success: true,
            result: {
              results: [
                {
                  text: "KnowledgeFlow 面向制造业客户。",
                  metadata: { file_name: "产品战略.pdf", page: 4, chunk_id: "chunk-1" },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function session(): ChatSession {
  return {
    id: "local-1",
    backendSessionId: "alice:s1",
    title: "产品/战略: 复盘",
    createdAt: 1,
    updatedAt: 2,
    messages: [
      { id: "m1", role: "user", content: "总结产品战略", createdAt: 1 },
      {
        id: "m2",
        role: "assistant",
        content: "产品面向制造业客户 [Source 1]。",
        createdAt: 2,
        response: chatResponse("产品面向制造业客户 [Source 1]。"),
      },
      { id: "m3", role: "error", content: "请求失败", createdAt: 3 },
    ],
  };
}

describe("session export", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders messages, citations, and run metrics as Markdown", () => {
    const markdown = sessionToMarkdown(session());

    expect(markdown).toContain("# 产品/战略: 复盘");
    expect(markdown).toContain("## 用户\n\n总结产品战略");
    expect(markdown).toContain("## 助手\n\n产品面向制造业客户 [Source 1]。");
    expect(markdown).toContain("### 参考来源\n\n- [1] 产品战略.pdf，第 4 页");
    expect(markdown).toContain("- 任务类型：knowledge");
    expect(markdown).toContain("- 总耗时：123 ms");
    expect(markdown).toContain("- Token：15");
    expect(markdown).toContain("## 错误\n\n> 请求失败");
  });

  it("downloads a sanitized Markdown filename and cleans up the object URL", () => {
    const createObjectURL = vi.fn(() => "blob:conversation");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    downloadSession(session());

    const anchor = click.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(anchor.download).toBe("产品-战略- 复盘.md");
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:conversation");
    click.mockRestore();
  });
});
