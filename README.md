# Enterprise Multi-Agent Intelligence Platform

> 面向企业知识检索、外部研究与综合分析场景的多智能体协作系统  
> Core Principle: **LLM Planning + Deterministic Execution**

---

## 1. Project Overview

Enterprise Multi-Agent Intelligence Platform 是一个面向企业复杂知识任务的多智能体系统。

系统能够根据用户目标动态进行任务拆解，并生成带依赖关系的 Task DAG，由不同 Specialist Agent 分工完成企业内部知识检索、外部信息调研、综合分析与最终报告生成。

与完全依赖 LLM 自主控制执行流程的 Agent 系统不同，本项目采用：

> **LLM Planning + Deterministic Execution**

即：

- LLM 负责理解用户目标、拆解任务、分配 Agent、生成任务依赖；
- Deterministic Scheduler 负责真正的 DAG 调度、并发、超时、重试和状态合并。

系统同时集成：

- Multi-Agent Collaboration
- Dynamic Task DAG
- Hybrid RAG
- Semantic Memory
- Agent / Skill / Tool Routing
- MCP Tool Integration
- Tool Governance
- Structured Observability
- Token / Latency / Retry / Cost Tracking
- Langfuse Integration

---

## 2. Motivation

企业复杂知识任务通常并不是单一问答问题。

例如：

> “结合公司内部资料和外部市场情况，分析 KnowledgeFlow 下一季度的发展机会。”

这个问题同时涉及：

1. 企业内部知识检索；
2. 外部市场信息调研；
3. 多源信息综合分析；
4. 策略建议生成。

如果仅使用单一 LLM，一方面需要向模型一次性输入大量上下文，另一方面难以控制工具调用、任务依赖、失败重试和执行顺序。

因此，本项目将复杂任务拆分为：

```text
User Goal
    ↓
Supervisor Planning
    ↓
Dynamic Task DAG
    ↓
Specialist Agents
    ↓
Skill / Tool Runtime
    ↓
Analysis
    ↓
Report
```

## 3. System Architecture

整体架构如下：

```
┌──────────────────────────────────────────────┐
│                  User / API                  │
│                   FastAPI                    │
└──────────────────────┬───────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────┐
│               Supervisor Agent               │
│                                              │
│  Intent Classification                       │
│  Task Decomposition                          │
│  Agent Assignment                            │
│  Dependency DAG Planning                     │
└──────────────────────┬───────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────┐
│            Deterministic Scheduler            │
│                                              │
│  Dependency Resolution                       │
│  Async Concurrent Execution                  │
│  Timeout / Retry                             │
│  State Merge                                 │
│  Failure Propagation                         │
└─────────────┬──────────────┬─────────────────┘
              │              │
              ▼              ▼
      ┌──────────────┐ ┌──────────────┐
      │  Knowledge   │ │   Research   │
      │    Agent     │ │    Agent     │
      └──────┬───────┘ └──────┬───────┘
             │                │
             └────────┬───────┘
                      ▼
               ┌──────────────┐
               │   Analysis   │
               │    Agent     │
               └──────┬───────┘
                      │
                      ▼
               ┌──────────────┐
               │    Report    │
               │    Agent     │
               └──────────────┘

```

底层 Runtime：

```
Agent
  ↓
Skill Router
  ↓
Skill
  ↓
ToolCall
  ↓
Generic Tool Executor
  ↓
Tool Registry / MCP
```

## 4. Multi-Agent Design

当前系统主要包含以下 Agent。

### Supervisor Agent

负责复杂任务的认知层规划：

- 判断任务类型；
- 将复杂用户目标拆解为多个 Task；
- 为 Task 分配 Specialist Agent；
- 生成 `depends_on` 依赖关系；
- 构造动态 Task DAG。

Supervisor 不直接负责具体工具执行。

### Knowledge Agent

负责企业内部知识检索和证据化回答。

典型流程：

```
Knowledge Agent
      ↓
document_search Skill
      ↓
RAG Tool
      ↓
Evidence Context
      ↓
Grounded Answer
```

Knowledge Agent 要求：

- 只依据企业知识库证据回答；
- 不得虚构不存在的数据；
- 尽量保留 `[Source N]` 引用；
- 证据不足时明确说明。

### Research Agent

负责外部市场研究、竞争对手调研等任务。

典型流程：

```
Research Agent
      ↓
competitor_research Skill
      ↓
search Tool
      ↓
External Information
      ↓
Research Summary
```

当前 Search Tool 的架构和调用链已经接通。

> 当前版本中 Search Tool 仍可运行于 Mock 模式，因此涉及真实互联网数据的 Demo 需要在真实 Search Provider 接入后才能形成完整外部研究闭环。

### Analysis Agent

负责综合多个上游 Agent 的结果。

例如：

```
T1 Knowledge
      │
      ├───────┐
      │       │
T2 Research   │
      │       │
      └───┬───┘
          ↓
     T3 Analysis
```

Analysis Agent 会读取 dependency results，并完成：

- 多源信息综合；
- 机会识别；
- 风险分析；
- 策略建议；
- Evidence Boundary 控制。

------

### Report Agent

负责将 Specialist Agent 的最终业务结果整理为面向用户的答案。

为了降低重复上下文带来的 Token 消耗，Report Agent 支持：

```
Normal Report Path
```

和：

```
Synthesis Fast Path
```

当上游已经存在：

```
synthesis_analysis
```

时，Report 不再重新读取完整 Tool / RAG Runtime Data，而只基于 Analysis Agent 已完成的综合结果进行轻量整理。

## 5. Dynamic DAG Scheduler

项目没有完全依赖 LangGraph 来处理动态 Task DAG。

LangGraph 主要负责 workflow-level orchestration：

```
START
  ↓
Supervisor
  ↓
Scheduler
  ↓
Report
  ↓
END
```

而动态 Task DAG 由自研 Scheduler 执行。

Scheduler 负责：

- Dependency Resolution
- Ready Task Detection
- Async Concurrent Execution
- Retry
- Timeout
- Centralized State Merge
- Task Runtime Tracking
- Failure Handling

核心思想：

```
LLM decides WHAT should be done.

Scheduler decides WHEN and HOW it should run.
```

## 6. Concurrent Task Execution

对于不存在依赖关系的 Task，Scheduler 会并发执行。

例如：

```
             Supervisor
                 │
                 ▼
          ┌──────┴──────┐
          │             │
          ▼             ▼
     T1 Knowledge    T2 Research
          │             │
          └──────┬──────┘
                 ▼
             T3 Analysis
```

其中：

```
T1.depends_on = []
T2.depends_on = []

T3.depends_on = [T1, T2]
```

因此：

```
T1 || T2
```

可以通过 `asyncio.gather` 并发执行。

## 7. Agent → Skill → Tool Architecture

项目没有让 Agent 直接绑定具体工具，而是采用三级能力抽象：

```
Goal
 ↓
Agent
 ↓
Skill
 ↓
Tool
```

例如：

```
Research Agent
      ↓
competitor_research
      ↓
search
```

或者：

```
Knowledge Agent
      ↓
document_search
      ↓
RAG Tool
```

三层分别表示：

```
Agent = Business Role

Skill = Reusable Capability

Tool = Atomic Action
```

这样可以减少 Agent 与具体底层工具之间的耦合。

## 8. Hybrid RAG

Knowledge Agent 使用 Hybrid Retrieval Pipeline。

整体流程：

```
User Query
    ↓
Query Rewrite
    ↓
Dense Retrieval
    +
BM25 Retrieval
    ↓
Reciprocal Rank Fusion
    ↓
CrossEncoder Reranking
    ↓
Top Evidence
    ↓
Evidence Context
    ↓
Grounded Generation
```

主要组件包括：

- Query Rewrite
- Dense Embedding Retrieval
- BM25
- Reciprocal Rank Fusion
- CrossEncoder Reranker
- Evidence Context Construction
- Source Citation

企业知识库向量数据存储于 ChromaDB。

### Retrieval Cache

Hybrid Retrieval 是读多写少的 CPU 密集操作，因此在检索层增加 Redis
Cache Aside：

```
Query Rewrite
    ↓
Redis Get (rewritten_query + filters + index_version)
    ├── hit  → cached public chunks
    └── miss → Hybrid Retrieval → Redis Set (TTL)
    ↓
Evidence Context
```

缓存约束：

- 只缓存公共知识块结果，不缓存 query、对话上下文、Memory、用户数据或凭据。
- key 中的 query 只以 SHA-256 出现，不落明文。
- TTL 由 `RAG_CACHE_TTL_SECONDS` 控制。
- `scripts/build_rag_index.py` 成功后写入 `data/chroma/index.version`；
  key 包含该版本，重建索引后旧缓存自然失效并由 TTL 清理。
- Redis 读 / 写失败都按 miss 处理，不影响检索。
- BM25 索引在进程启动时构建；重建知识库后需要重启后端。

## 9. Memory System

项目将 Workflow State、RAG 和 Memory 明确分离。

### Workflow State

用于当前 Workflow 的临时执行状态。

### RAG

用于存储企业客观知识。

### Memory

用于保存跨 Session 有价值的历史信息和用户偏好。

Memory 体系包括：

```
Conversation Memory
Episodic Memory
Semantic Memory
```

Semantic Memory 支持：

- semantic retrieval；
- memory extraction；
- similarity matching；
- memory consolidation。

Consolidation 决策包括：

```
ADD
UPDATE
SKIP
DELETE
```

同时设计 Memory Fast Path，在明显没有长期记忆价值的消息上跳过 Memory LLM 调用，以减少额外 Token 消耗。

## 10. MCP Integration

项目支持 Model Context Protocol。

MCP Runtime 主要包括：

```
MCP Server
    ↓
Tool Discovery
    ↓
MCP Adapter
    ↓
Internal Tool Registry
    ↓
Generic Tool Executor
```

MCP 与 Agent 业务逻辑解耦，使外部能力可以动态接入现有 Tool Runtime。

## 11. Tool Governance

系统中的工具调用需要经过 Policy Engine。

Policy 包括：

```
ALLOW

REQUIRE_APPROVAL

DENY
```

执行链：

```
Agent
 ↓
Skill
 ↓
ToolCall
 ↓
Policy Engine
 ↓
Generic Executor
 ↓
Tool
```

Tool Executor 同时负责：

- Timeout
- Exception Handling
- Latency Tracking
- Policy Result Recording

------

## 12. Observability

项目实现了一套独立于 LangGraph 的 Structured Observability。

基于 `ContextVar` 为每个 Workflow 维护独立运行上下文，可以记录：

- workflow_id
- task_id
- agent
- skill
- tool
- LLM calls
- input tokens
- output tokens
- task latency
- tool latency
- workflow latency
- retry count
- memory calls
- estimated cost

典型 Trace：

```
workflow_started
        ↓
memory_fast_path
        ↓
supervisor_completed
        ↓
task_started
        ↓
tool_call
        ↓
llm_call
        ↓
task_completed
        ↓
scheduler_completed
        ↓
report_fast_path
        ↓
workflow_completed
```

同时预留 Langfuse Integration，用于：

- LangGraph Trace Visualization
- LLM Generation Tracking
- Session Tracking
- Prompt / Response Inspection
- Token Observation

## 13. Report Context Optimization

在早期版本中，Report Agent 会同时读取：

```
Full Tasks
+
Tool Results
+
RAG Chunks
+
Agent Results
```

导致大量重复上下文。

一次复杂 Workflow 中：

```
Report Input Tokens = 7007
Total Input Tokens  = 9717
```

随后引入：

```
Context Pruning
+
Synthesis Fast Path
```

优化后：

| Metric                | Before  | After   | Improvement |
| --------------------- | ------- | ------- | ----------- |
| Report Input Tokens   | 7007    | 1831    | ↓ 73.9%     |
| Workflow Input Tokens | 9717    | 4550    | ↓ 53.2%     |
| Total Tokens          | 13892   | 8527    | ↓ 38.6%     |
| Report Latency        | 8.61 s  | 7.20 s  | ↓ 16.3%     |
| Workflow Latency      | 32.92 s | 32.16 s | ↓ 2.3%      |

该优化说明：

> 对 Multi-Agent 系统而言，Agent 数量并不是唯一成本来源，跨 Agent Context Duplication 同样是重要的 Token Cost 来源。

------

## 14. Example Workflow

用户请求：

```
结合公司内部资料和外部市场信息，
分析 KnowledgeFlow 下一季度的发展机会，
并给出优先级建议。
```

Supervisor 动态规划：

```
T1
Knowledge Agent
收集内部 KnowledgeFlow 产品与战略资料

T2
Research Agent
调研外部市场与竞争信息

T3
Analysis Agent
depends_on = [T1, T2]

综合内部与外部信息并生成策略建议
```

Scheduler 执行：

```
T1 Knowledge ─────┐
                  ├──→ T3 Analysis ───→ Report
T2 Research ──────┘
```

其中 T1 和 T2 并发执行。

------

## 15. Regression Testing

项目提供固定 Demo Regression Suite，用于验证系统核心架构行为。

测试重点不是仅检查 HTTP 200，而是检查：

```
Agent Routing
Skill Routing
Tool Routing
DAG Dependency
Parallel Tasks
Trace Events
Retry
Token Regression
Memory Behavior
```

典型 Demo Case：

```
TC01 RAG Basic

TC02 Internal Knowledge

TC03 Research

TC04 Complex Multi-Agent DAG

TC05 Semantic Memory

TC06 Evidence-based Synthesis
```

Complex Workflow 还可以对输入 Token 设置上限，以避免未来修改导致 Context 膨胀重新出现。

## 16. Project Structure

```
enterprise-multi-agent/

├── app/
│   ├── agents/
│   │   ├── supervisor.py
│   │   ├── knowledge.py
│   │   ├── research.py
│   │   ├── analysis.py
│   │   └── report.py
│   │
│   ├── graph/
│   │   ├── graph.py
│   │   ├── scheduler.py
│   │   └── state.py
│   │
│   ├── skills/
│   │   ├── registry.py
│   │   └── router.py
│   │
│   ├── tools/
│   │   ├── registry.py
│   │   ├── executor.py
│   │   └── policy.py
│   │
│   ├── rag/
│   │   ├── retriever.py
│   │   ├── reranker.py
│   │   ├── query_rewriter.py
│   │   └── version.py
│   │
│   ├── cache/
│   │   ├── keys.py
│   │   └── rag.py
│   │
│   ├── memory/
│   │   ├── manager.py
│   │   ├── extractor.py
│   │   ├── consolidator.py
│   │   └── router.py
│   │
│   ├── auth/
│   │   ├── router.py
│   │   ├── service.py
│   │   ├── repository.py
│   │   ├── jwt.py
│   │   └── passwords.py
│   │
│   ├── db/
│   │   ├── base.py
│   │   ├── session.py
│   │   └── models/
│   │
│   ├── security/
│   │   ├── auth.py
│   │   ├── session.py
│   │   ├── limits.py
│   │   └── rate_limit.py
│   │
│   ├── infra/
│   │   └── redis.py
│   │
│   ├── mcp/
│   │
│   ├── observability/
│   │   ├── context.py
│   │   ├── tracer.py
│   │   ├── llm_runtime.py
│   │   └── langfuse_integration.py
│   │
│   └── main.py
│
├── alembic/
│   └── versions/
│
├── scripts/
│   └── create_user.py
│
├── knowledge_base/
│
├── data/
│
├── frontend/
│   └── src/
│       ├── App.tsx
│       ├── api.ts
│       ├── storage.ts
│       ├── export.ts
│       └── components/
│
├── tests/
│   ├── demo_cases.json
│   └── run_demo_regression.py
│
├── .env
└── README.md
```

## 17. Technology Stack

| Layer                  | Technology              |
| ---------------------- | ----------------------- |
| Backend                | FastAPI                 |
| Frontend               | React 19 + TypeScript   |
| Build / Frontend Tests | Vite + Vitest           |
| Agent Workflow         | LangGraph               |
| LLM                    | DeepSeek                |
| Concurrency            | asyncio                 |
| Data Validation        | Pydantic                |
| Vector Database        | ChromaDB                |
| Dense Retrieval        | SentenceTransformers    |
| Sparse Retrieval       | BM25                    |
| Fusion                 | Reciprocal Rank Fusion  |
| Reranking              | CrossEncoder            |
| Memory Storage         | PostgreSQL + ChromaDB   |
| Cache / Rate Limit     | Redis (`redis.asyncio`) |
| External Tool Protocol | MCP                     |
| Observability          | Custom Structured Trace |
| LLM Observability      | Langfuse                |
| Testing                | Python + httpx          |

------

## 18. Quick Start

### Install

```
python -m venv .venv
```

Windows:

```
.\.venv\Scripts\Activate.ps1
```

Install dependencies:

```
pip install -r requirements.txt
```

Start PostgreSQL (and optionally Redis) and apply the schema migration:

```text
docker compose up -d postgres redis
python -m alembic upgrade head
```

The host-side API uses `DATABASE_URL` from `.env`. The default example points
to PostgreSQL on `127.0.0.1:5432`. Runtime code never calls `create_all()`.

Redis is optional. When `REDIS_URL` is empty the app starts exactly as before;
`/health` reports `"redis": "disabled"`. With Redis configured, the client is
created during startup and closed during shutdown, and `/health` reports
`ok` or `unavailable`. Redis is the shared infrastructure for the cache and
distributed rate-limit layers.

------

### Environment

Copy `.env.example` to `.env` and fill in real values:

```
LLM_API_KEY=your_api_key
LLM_BASE_URL=https://api.deepseek.com
LLM_MODEL=deepseek-chat

# Optional. Empty disables Redis-backed features.
REDIS_URL=redis://127.0.0.1:6379/0
REDIS_KEY_PREFIX=ema
RAG_CACHE_ENABLED=true
RAG_CACHE_TTL_SECONDS=300

# Distributed rate limiting. Defaults: enabled in demo, disabled in dev;
# per-minute falls back to DEMO_RATE_LIMIT_PER_MINUTE.
# RATE_LIMIT_ENABLED=true
# RATE_LIMIT_PER_MINUTE=10
RATE_LIMIT_WINDOW_SECONDS=60

# User authentication. Generate with:
#   python -c "import secrets; print(secrets.token_urlsafe(64))"
JWT_SECRET_KEY=replace-with-a-random-64-byte-string
ACCESS_TOKEN_TTL_SECONDS=900
REFRESH_TOKEN_TTL_DAYS=7
REFRESH_TOKEN_DELIVERY=cookie
REFRESH_TOKEN_COOKIE_SECURE=false
AUTH_ALLOW_REGISTRATION=true

LANGFUSE_PUBLIC_KEY=
LANGFUSE_SECRET_KEY=
LANGFUSE_BASE_URL=

LLM_INPUT_COST_PER_1M_USD=0
LLM_OUTPUT_COST_PER_1M_USD=0
```

All secrets are read from the environment — nothing is hardcoded.
Do not commit `.env` (it is gitignored; `.env.example` is the safe template).

------

### Start API

```
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Open:

```
http://127.0.0.1:8000/docs
```

### Start frontend

```powershell
cd frontend
npm install
npm run dev
```

The UI runs at `http://127.0.0.1:5173` and proxies `/api` and `/health` to the
backend, so authentication cookies stay same-origin. See
[`frontend/README.md`](frontend/README.md) for the token model, per-user
session isolation, Redis/rate-limit indicators, and the Vitest suite.

### Database migrations

```text
# Upgrade to the newest schema
python -m alembic upgrade head

# Roll back one revision
python -m alembic downgrade -1

# Re-apply the revision
python -m alembic upgrade head
```

PostgreSQL is the authoritative store for all memory records. Chroma contains
only the semantic vector index. If a Chroma write fails after the PostgreSQL
commit, repair the index with:

```text
python scripts/rebuild_memory_index.py
```

Run the PostgreSQL-only integration checks against an isolated test database:

```powershell
docker compose exec postgres createdb -U postgres enterprise_multi_agent_test
$env:TEST_DATABASE_URL = "postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/enterprise_multi_agent_test"
python -m pytest tests/memory tests/auth -v
```

The migration test intentionally runs `upgrade -> downgrade -> upgrade`; never
point `TEST_DATABASE_URL` at a database containing data you need. It now covers
`memory_records`, `users`, and `refresh_tokens`.

------

### Demo Mode (public deployment)

`APP_MODE` selects the runtime profile. It defaults to `dev`, which is the
original behaviour: no auth, Swagger on, MCP connected.

For anything reachable from the internet, set `APP_MODE=demo`:

| | `dev` | `demo` |
|---|---|---|
| Server-side auth | optional JWT; no credentials = local principal | `X-API-Key` / Bearer API Key / Bearer JWT, else 401 |
| `/docs`, `/redoc`, `/openapi.json` | enabled | **404** |
| MCP servers | connected | **never started** (no `npx` subprocess) |
| Filesystem / shell / calculator tools | per `TOOL_POLICIES` | **hard DENY**, enforced at the executor |
| Session scope | global for local; namespaced for JWT (`user:<uuid>:<id>`) | namespaced per principal (`alice:<id>`, `user:<uuid>:<id>`) |
| Rate limit / concurrency / token budget | off | enforced; rate limit is Redis-shared across workers when configured |

```
APP_MODE=demo
DEMO_API_KEYS=alice:<random-string>,bob:<random-string>
DEMO_RATE_LIMIT_PER_MINUTE=10
DEMO_MAX_CONCURRENT_REQUESTS=2
DEMO_MAX_TOKENS_PER_REQUEST=50000
DEMO_REQUEST_TIMEOUT_SECONDS=180

# Optional distributed rate-limit overrides.
# RATE_LIMIT_ENABLED=true
# RATE_LIMIT_PER_MINUTE=10
RATE_LIMIT_WINDOW_SECONDS=60
```

Notes:

- `demo` mode with an empty `DEMO_API_KEYS` **refuses to start** (fail closed).
- Startup logs the active mode (`[APP] mode = ...`). Confirm it on the host —
  forgetting to set `APP_MODE` silently gives you `dev`.
- Application-layer keys and Cloudflare Access are complementary, not
  alternatives. Access gates browsers; API keys gate direct calls that bypass it.
- `POST /api/chat` rate limiting uses a Redis-backed sliding window when
  `REDIS_URL` is set, so multiple uvicorn workers share one quota. If Redis is
  unavailable it falls back to a per-process fixed window; that fallback is
  best-effort, so aggregate traffic can briefly exceed the shared limit while
  Redis is down. A rejected request returns `429` with `Retry-After`,
  `X-RateLimit-Limit`, and `X-RateLimit-Remaining`.
- Concurrency limiting and token budgets are still per-process/per-request.
  Keep a single worker if you need a hard global concurrency cap.

------

### User Authentication (JWT + Refresh Token)

Registered users authenticate with a short-lived JWT access token plus an
opaque, rotating refresh token. This is additive: `dev` mode still accepts
unauthenticated requests as the local principal, and `demo` mode still accepts
`DEMO_API_KEYS`. `/api/chat` accepts a JWT exactly like an API key, and the
user's sessions are namespaced as `user:<uuid>:<id>`.

| Endpoint | Auth | Description |
|---|---|---|
| `POST /api/auth/register` | none | Create an account (201). Disabled in `demo` unless `AUTH_ALLOW_REGISTRATION=true`. |
| `POST /api/auth/login` | none | Email + password → access token, refresh token, user. |
| `POST /api/auth/refresh` | refresh token | Rotate the refresh token, issue a new access token. |
| `POST /api/auth/logout` | refresh token | Revoke the token family, clear the cookie (204). |
| `POST /api/auth/logout-all` | Bearer access token | Revoke every refresh token and invalidate existing access tokens (204). |
| `GET /api/auth/me` | Bearer access token | Current user profile. |

`POST /api/auth/register` example (dev mode):

```bash
curl -X POST http://127.0.0.1:8000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","password":"correct-horse-battery-staple"}'
```

Login with `REFRESH_TOKEN_DELIVERY=body` (CLI, tests, mobile) returns the
refresh token in the JSON body:

```bash
curl -X POST http://127.0.0.1:8000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","password":"correct-horse-battery-staple"}'
```

```json
{
  "access_token": "eyJ...",
  "refresh_token": "rt_...",
  "token_type": "bearer",
  "expires_in": 900,
  "user": {"id": "...", "email": "alice@example.com", "display_name": "alice"}
}
```

Then refresh and call the API:

```bash
curl -X POST http://127.0.0.1:8000/api/auth/refresh \
  -H "Content-Type: application/json" \
  -d '{"refresh_token":"rt_..."}'

curl http://127.0.0.1:8000/api/auth/me \
  -H "Authorization: Bearer eyJ..."
```

With `REFRESH_TOKEN_DELIVERY=cookie` (the default, intended for browsers) the
refresh token is never in the response body. It is set as an `HttpOnly` cookie
scoped to `/api/auth`, so keep a cookie jar:

```bash
curl -c cookies.txt -X POST http://127.0.0.1:8000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","password":"correct-horse-battery-staple"}'

curl -b cookies.txt -c cookies.txt -X POST http://127.0.0.1:8000/api/auth/refresh
curl -b cookies.txt -X POST http://127.0.0.1:8000/api/auth/logout
```

Relevant settings:

| Variable | Default | Notes |
|---|---|---|
| `JWT_SECRET_KEY` | — | **Required in every mode**; at least 32 bytes. Startup fails fast if it is missing or too short. |
| `ACCESS_TOKEN_TTL_SECONDS` | `900` | Short by design; refresh instead of extending it. |
| `REFRESH_TOKEN_TTL_DAYS` | `7` | Sliding lifetime of a token family. |
| `REFRESH_TOKEN_DELIVERY` | `cookie` | `cookie` (browser) or `body` (CLI/tests). |
| `REFRESH_TOKEN_COOKIE_SECURE` | `false` | Set `true` behind HTTPS. |
| `REFRESH_TOKEN_REUSE_GRACE_SECONDS` | `10` | Tolerates concurrent refreshes without treating them as theft. |
| `AUTH_ALLOW_REGISTRATION` | auto | Defaults to enabled in `dev`, disabled in `demo`. |
| `PASSWORD_MIN_LENGTH` | `8` | Passwords are hashed with Argon2id. |
| `PASSWORD_MAX_LENGTH` | `128` | Bounds hashing cost. |

To seed an account without exposing registration:

```text
python scripts/create_user.py --email alice@example.com --display-name Alice
```

Security properties:

- Passwords are hashed with Argon2id; unknown emails still run a dummy hash so
  login timing does not reveal whether an account exists.
- Refresh tokens are 48 random bytes (`rt_` prefix), stored only as SHA-256
  hashes. Every refresh rotates the token; the old row points at its successor.
- Reusing an already-rotated refresh token is treated as theft: the whole token
  family is revoked and `token_version` is bumped, killing outstanding access
  tokens too. Concurrent tab refreshes are covered by the grace window.
- Access tokens carry `sub`, `typ`, `jti`, `iat`, `exp`, `iss`, `aud`, and
  `ver`; `ver` is compared with `users.token_version`, which `logout-all`
  increments.
- Email addresses are normalized (trimmed, lowercased) and unique. Login
  failures return one generic message for both wrong password and unknown email.
- Registration is disabled by default in `demo` mode (fail closed for public
  deployments), and the refresh cookie is `HttpOnly` + `SameSite=Lax`.

---

### Security Tests

```
python -m pytest tests/security -v
```

In-process (no server, no LLM, no cost). Covers unauthorized access, session
cross-reads, dangerous-tool denial, rate/concurrency limits, and the token budget.

Authentication has two layers:

```
# Unit tests: hashing, JWT encoding/decoding, token generation, config
# validation. No database required.
python -m pytest tests/auth/test_passwords.py tests/auth/test_jwt.py \
  tests/auth/test_tokens.py tests/auth/test_config.py -v

# Integration tests: registration, login, refresh rotation, reuse detection,
# logout/logout-all, cookie delivery. Requires TEST_DATABASE_URL.
$env:TEST_DATABASE_URL = "postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/enterprise_multi_agent_test"
python -m pytest tests/auth tests/memory -v
```

Integration tests are skipped (not failed) when `TEST_DATABASE_URL` is unset,
so the unit suite stays runnable on a laptop without PostgreSQL.

The Redis rate-limit integration suite is skipped unless `REDIS_TEST_URL` is
set. Point it at an isolated database and run:

```powershell
$env:REDIS_TEST_URL = "redis://127.0.0.1:6379/15"
python -m pytest tests/integration/test_rate_limit_redis.py -v
```

It covers the Lua sliding window, window expiry, 200 concurrent requests against
one quota, and two independent clients sharing the same key.

------

### Frontend Tests

```powershell
cd frontend
npm run test
npm run lint
npm run build
```

Vitest + Testing Library cover the API client (JWT refresh/replay, rate-limit
headers, auth errors), owner-scoped `localStorage`, Markdown export, sidebar
search, citations, and an App-level integration flow with mocked `fetch`.

### Run Regression Suite

```
python tests/run_demo_regression.py
```

## 19. Core Design Decisions

### Why not let LLM directly control execution?

LLM is good at:

```
Understanding
Planning
Reasoning
```

but deterministic runtime should control:

```
Dependency
Concurrency
Retry
Timeout
State Merge
```

Therefore:

> LLM Planning + Deterministic Execution

------

### Why Agent → Skill → Tool?

To separate:

```
Business Role
Reusable Capability
Atomic Action
```

and reduce coupling between Agent logic and external tools.

------

### Why custom Scheduler if LangGraph already exists?

LangGraph is used for stable workflow-level orchestration.

The custom Scheduler is responsible for runtime Task DAGs dynamically generated by the Supervisor.

```
LangGraph
→ Static high-level workflow

Scheduler
→ Dynamic runtime task DAG
```

------

### Why separate RAG and Memory?

```
RAG
= Enterprise Knowledge

Memory
= Historical User / Task Context

State
= Current Workflow Runtime
```

These three types of context have different lifecycle and consistency requirements and should not be mixed together.

------

## 20. Current Limitations

Current version still has several areas that can be improved:

1. External Search may still run in Mock mode depending on configuration.
2. Cross-Agent citation preservation can be further improved.
3. Analysis Agent still needs stricter evidence-boundary control for unsupported external facts.
4. Tool Trace currently has room to improve Task / Agent attribution.
5. Langfuse integration can be extended with more custom spans.
6. Cost estimation requires actual model pricing configuration.

These limitations are intentionally kept visible instead of being hidden by generated content.
