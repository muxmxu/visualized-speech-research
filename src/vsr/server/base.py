"""Token check, error bodies and static files shared by the workbench and the shared player."""

import secrets
import traceback
from collections.abc import Callable
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

WEB = Path(__file__).resolve().parents[1] / "web"


def create_base(tokens: Callable[[], list[str]], lifespan=None) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

    @app.middleware("http")
    async def authenticate(request: Request, call_next):
        # The routed path: request.url is rebuilt from the client's Host header.
        path = request.scope["path"]
        if path == "/api" or path.startswith("/api/"):
            given = request.headers.get("Authorization", "").encode("latin-1")
            if not any(secrets.compare_digest(given, f"Bearer {t}".encode()) for t in tokens()):
                return JSONResponse(
                    {
                        "error": "Unauthorized",
                        "detail": "Invalid or missing token",
                        "traceback": None,
                    },
                    status_code=401,
                )
        return await call_next(request)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException):
        return JSONResponse(
            {"error": "HTTP error", "detail": str(exc.detail), "traceback": None},
            status_code=exc.status_code,
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        return JSONResponse(
            {"error": "Validation error", "detail": str(exc), "traceback": None}, status_code=422
        )

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, exc: Exception):
        return JSONResponse(
            {
                "error": type(exc).__name__,
                "detail": str(exc),
                "traceback": "".join(traceback.format_exception(exc)),
            },
            status_code=500,
        )

    return app


def register_static(app: FastAPI) -> None:
    """Serve the built frontend. Register last: the path matches everything."""

    @app.get("/{path:path}")
    async def static(path: str):
        if path == "api" or path.startswith("api/"):
            raise HTTPException(404, "Not Found")
        try:
            target = (WEB / path).resolve()
            found = target.is_relative_to(WEB) and target.is_file()
        except (OSError, ValueError):
            # A name no file system accepts (too long, NUL) names no file.
            found = False
        return FileResponse(target if found else WEB / "index.html")
