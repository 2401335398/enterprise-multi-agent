from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    llm_api_key: str
    llm_base_url: str
    llm_model: str

    database_url: str = (
        "postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/enterprise_multi_agent"
    )
    database_pool_size: int = 5
    database_max_overflow: int = 10
    database_pool_timeout_seconds: float = 30.0
    database_connect_timeout_seconds: float = 10.0
    database_command_timeout_seconds: float = 30.0

    # ========================================================
    # Redis（可选基础设施）
    #
    # REDIS_URL 为空 = 关闭 Redis 相关功能，应用行为与
    # 未引入 Redis 时完全一致。
    #
    # Compose 中 backend 会通过环境变量覆盖为 redis 服务名；
    # 本机直接运行 uvicorn 时指向 127.0.0.1。
    # ========================================================

    redis_url: str = ""
    redis_key_prefix: str = "ema"

    # 故障时快速失败，避免 Redis 抖动拖慢聊天请求。
    redis_connect_timeout_seconds: float = 1.0
    redis_socket_timeout_seconds: float = 0.5

    redis_max_connections: int = 20
    redis_health_check_interval_seconds: int = 30

    # ========================================================
    # RAG 检索缓存
    #
    # 只在 REDIS_URL 已配置时生效。
    # 缓存 value 只包含公共知识块检索结果，
    # 不包含 query、对话上下文、memory 或任何凭据。
    # ========================================================

    rag_cache_enabled: bool = True
    rag_cache_ttl_seconds: int = 300

    # ========================================================
    # 运行模式
    #
    #   dev  —— 现状：无鉴权、Swagger 开启、MCP 正常启动
    #   demo —— 公网演示：强制鉴权、关闭文档、不启 MCP、
    #           禁用高风险工具、限流限并发限 token
    #
    # 默认 dev，保证现有行为完全不变。
    # ========================================================

    app_mode: str = "dev"

    # ========================================================
    # 演示模式配置
    # ========================================================

    # "alice:key1,bob:key2"
    # 演示模式下为空则拒绝启动（fail closed）
    demo_api_keys: str = ""

    demo_rate_limit_per_minute: int = 10

    demo_max_concurrent_requests: int = 2

    # 单次请求（整个 DAG）的 token 上限
    demo_max_tokens_per_request: int = 50000

    demo_request_timeout_seconds: float = 180.0

    # ========================================================
    # 分布式限流
    #
    # 未显式配置时：
    #   RATE_LIMIT_ENABLED = None -> demo 模式开启，dev 模式关闭
    #   RATE_LIMIT_PER_MINUTE = None -> 沿用 demo 模式的限额
    #
    # Redis 可用时，多个 worker 共享同一个滑动窗口；
    # Redis 不可用时降级为进程内固定窗口。
    #
    # 限额作用于 rate_limit_window_seconds 窗口；
    # 默认 60 秒，所以命名为 per_minute。
    # ========================================================

    rate_limit_enabled: bool | None = None
    rate_limit_per_minute: int | None = None
    rate_limit_window_seconds: int = 60

    # ========================================================
    # 用户认证：JWT + Refresh Token
    #
    # 与 demo API Key 并存：
    #   dev  -> 无凭据时仍是 local
    #   demo -> X-API-Key / Bearer API Key 继续可用
    #   两者都接受有效的用户 JWT
    # ========================================================

    jwt_secret_key: str = ""
    jwt_algorithm: str = "HS256"
    jwt_issuer: str = "enterprise-multi-agent"
    jwt_audience: str = "enterprise-multi-agent-api"
    jwt_leeway_seconds: int = 30

    access_token_ttl_seconds: int = 900
    refresh_token_ttl_days: int = 7

    # cookie：浏览器使用 HttpOnly Cookie
    # body：CLI / 测试使用，登录响应里返回 refresh_token
    refresh_token_delivery: Literal["cookie", "body"] = "cookie"
    refresh_token_cookie_name: str = "refresh_token"
    refresh_token_cookie_secure: bool = False
    refresh_token_cookie_samesite: Literal[
        "lax", "strict", "none"
    ] = "lax"
    refresh_token_reuse_grace_seconds: int = 10

    # 不显式配置时：dev 允许注册，demo 默认关闭。
    auth_allow_registration: bool | None = None

    password_min_length: int = 8
    password_max_length: int = 128

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )

    @property
    def is_demo(self) -> bool:
        return self.app_mode.strip().lower() == "demo"

    @property
    def registration_enabled(self) -> bool:
        if self.auth_allow_registration is None:
            return not self.is_demo
        return self.auth_allow_registration

    @property
    def redis_namespace(self) -> str:
        """
        Redis key 命名空间。

        带上 app_mode，避免本地 dev、demo、测试共用
        同一个 Redis 时互相读到对方的缓存或计数。
        """
        return (
            f"{self.redis_key_prefix}:"
            f"{self.app_mode.strip().lower()}"
        )

    @property
    def rate_limiting_enabled(self) -> bool:
        """demo 默认开启限流，dev 默认关闭；可显式覆盖。"""
        if self.rate_limit_enabled is None:
            return self.is_demo
        return self.rate_limit_enabled

    @property
    def rate_limit_per_minute_value(self) -> int:
        """未单独配置时沿用 demo 限额。"""
        if self.rate_limit_per_minute is None:
            return self.demo_rate_limit_per_minute
        return self.rate_limit_per_minute


settings = Settings()

"""
.env
 ↓
Settings
 ↓
整个应用统一读取配置

以后 Redis、PostgreSQL、Langfuse 都放这里。
"""
