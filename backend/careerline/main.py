# SPDX-License-Identifier: Apache-2.0
"""App factory. Run with: ``uvicorn careerline.main:create_app --factory``."""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from starlette.types import Scope

from careerline import __version__, db
from careerline.ai.routes import router as ai_router
from careerline.api_access.mcp import router as mcp_router
from careerline.api_access.routes import router as api_tokens_router
from careerline.assistant.routes import ASSISTANT_EXTRACT_PATH
from careerline.assistant.routes import router as assistant_router
from careerline.auth.oidc import router as oidc_router
from careerline.auth.routes import router as auth_router
from careerline.auth.sessions import DB
from careerline.config import Settings, get_settings
from careerline.data.routes import IMPORT_PATH as DATA_IMPORT_PATH
from careerline.data.routes import router as data_router
from careerline.discovery.routes import router as discovery_router
from careerline.errors import ApiError, install_error_handlers
from careerline.insights.routes import router as insights_router
from careerline.materials.routes import router as materials_router
from careerline.net import SafeFetcher, fetcher_factory
from careerline.notify.routes import router as notify_router
from careerline.security.crypto import FieldCipher
from careerline.security.middleware import (
    BodySizeLimitMiddleware,
    SecurityHeadersMiddleware,
    StaticCompressionMiddleware,
)
from careerline.tracker.files import UPLOAD_PATH_PATTERN
from careerline.tracker.files import router as tracker_files_router
from careerline.tracker.followups import router as tracker_followups_router
from careerline.tracker.people import router as tracker_people_router
from careerline.tracker.routes import router as tracker_router
from careerline.vault.imports import IMPORT_PATH
from careerline.vault.imports import router as import_router
from careerline.vault.routes import router as vault_router


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    docs = settings.env == "development"

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        db.init_engine(settings.async_database_url)
        if settings.demo_mode:
            await _seed_demo(app.state.cipher)
        try:
            yield
        finally:
            await db.dispose_engine()

    app = FastAPI(
        title="CareerLine",
        version=__version__,
        lifespan=lifespan,
        docs_url="/api/docs" if docs else None,
        redoc_url=None,
        openapi_url="/api/openapi.json" if docs else None,
    )
    app.state.settings = settings
    app.state.cipher = FieldCipher(settings.encryption_keys.get_secret_value())
    app.state.fetcher_factory = fetcher_factory(settings)
    # The sign-in provider is configured by the admin, so it may live on the LAN.
    app.state.oidc_fetcher_factory = lambda: SafeFetcher(allow_private=True)

    install_error_handlers(app)
    app.include_router(auth_router)
    app.include_router(vault_router)
    app.include_router(import_router)
    app.include_router(tracker_router)
    app.include_router(tracker_people_router)
    app.include_router(tracker_files_router)
    app.include_router(tracker_followups_router)
    app.include_router(discovery_router)
    app.include_router(ai_router)
    app.include_router(materials_router)
    app.include_router(assistant_router)
    app.include_router(insights_router)
    app.include_router(notify_router)
    app.include_router(data_router)
    app.include_router(oidc_router)
    app.include_router(api_tokens_router)
    app.include_router(mcp_router)

    @app.get("/api/healthz", include_in_schema=False)
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/readyz", include_in_schema=False)
    async def readyz(session: DB) -> dict[str, str]:
        await session.execute(text("SELECT 1"))
        return {"status": "ok"}

    if settings.static_dir is not None:
        _mount_spa(app, settings.static_dir)

    app.add_middleware(StaticCompressionMiddleware)
    # Added last = outermost, so headers apply even to 413 and error responses.
    app.add_middleware(
        BodySizeLimitMiddleware,
        max_bytes=settings.max_body_bytes,
        overrides=[
            ("POST", re.escape(IMPORT_PATH), settings.import_max_bytes),
            ("POST", re.escape(ASSISTANT_EXTRACT_PATH), settings.import_max_bytes),
            ("POST", UPLOAD_PATH_PATTERN, settings.attachment_max_bytes),
            ("POST", re.escape(DATA_IMPORT_PATH), settings.import_archive_max_bytes),
        ],
    )
    app.add_middleware(SecurityHeadersMiddleware, hsts=settings.hsts, docs_enabled=docs)
    return app


async def _seed_demo(cipher: FieldCipher) -> None:
    from careerline.demo import seed_demo

    async with db.get_sessionmaker()() as session:
        await seed_demo(session, cipher)
        await session.commit()


class _Assets(StaticFiles):
    """Built files have a hash in their name, so a browser can keep them for good."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code in (200, 304):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def _mount_spa(app: FastAPI, static_dir: Path) -> None:
    root = static_dir.resolve()
    index_file = root / "index.html"
    if not index_file.is_file():
        raise RuntimeError(f"CAREERLINE_STATIC_DIR has no index.html: {root}")
    if (root / "assets").is_dir():
        app.mount("/assets", _Assets(directory=root / "assets"), name="assets")

    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def spa(path: str) -> Response:
        if path == "api" or path.startswith("api/"):
            raise ApiError(404, "not_found", "Not found.")
        if path:
            candidate = (root / path).resolve()
            if candidate.is_file() and candidate.is_relative_to(root):
                return FileResponse(candidate)
        return HTMLResponse(
            index_file.read_text(encoding="utf-8"), headers={"Cache-Control": "no-cache"}
        )
