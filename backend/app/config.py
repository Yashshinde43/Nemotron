"""Centralised configuration loaded from environment variables / backend/.env."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "PayWise API"
    log_level: str = "INFO"
    database_url: str = f"sqlite:///{(BACKEND_DIR / 'paywise.db').as_posix()}"
    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000,https://meet.google.com"

    # --- Hindsight (persistent memory layer) ---
    hindsight_base_url: str =  "http://localhost:8888"         # e.g. https://api.hindsight.vectorize.io or http://localhost:8888
    hindsight_api_key: str = ""           # hsk_... for Hindsight Cloud; optional for local OSS server
    hindsight_bank_prefix: str = "paywise"
    hindsight_timeout_seconds: float = 120.0
    hindsight_recall_budget: str = "mid"
    hindsight_reflect_budget: str = "low"

    # --- LLM (OpenAI-compatible chat completions; Groq or Azure OpenAI) ---
    llm_base_url: str = "https://api.groq.com/openai/v1"
    llm_api_key: str = ""
    llm_model: str = "openai/gpt-oss-120b"
    azure_openai_api_version: str = "2024-10-21"
    llm_timeout_seconds: float = 45.0
    llm_max_retries: int = 2

    # --- Cash-flow assumptions (deterministic, configurable) ---
    cashflow_horizon_days: int = 30

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def hindsight_configured(self) -> bool:
        return bool(self.hindsight_base_url)

    @property
    def llm_configured(self) -> bool:
        return bool(self.llm_api_key and self.llm_base_url and self.llm_model)


@lru_cache
def get_settings() -> Settings:
    return Settings()
