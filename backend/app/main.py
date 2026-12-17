"""FastAPI entrypoint."""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import get_settings
from .db import SessionLocal, init_db
from .routers import core, memory, workflows
from .services.llm import get_llm
from .services.memory import get_memory

settings = get_settings()
logging.basicConfig(level=getattr(logging, settings.log_level.upper(), logging.INFO),
                    format="%(asctime)s %(levelname)s [%(name)s] %(message)s")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    # Auto-seed demo dataset if DB is empty so first launch works out of the box
    from .seed import seed_if_empty
    with SessionLocal() as db:
        seed_if_empty(db)
    yield


app = FastAPI(title=settings.app_name, lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origin_list, allow_credentials=True,
                   allow_methods=["*"], allow_headers=["*"])

app.include_router(core.router)
app.include_router(workflows.router)
app.include_router(memory.router)


@app.get("/api/health")
def health():
    llm = get_llm()
    return {
        "status": "ok",
        "hindsight": get_memory().status(),
        "llm": {"configured": llm.configured, "model": llm.model if llm.configured else None,
                "base_url": settings.llm_base_url if llm.configured else None},
    }
