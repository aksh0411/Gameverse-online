import os
import sys
import time as _time
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles

_logger = logging.getLogger("gameverse.timing")

# Ensure backend directory is in sys.path so imports like 'import database' work
_backend_dir = os.path.dirname(os.path.abspath(__file__))
if _backend_dir not in sys.path:
    sys.path.insert(0, _backend_dir)

import database
import psycopg
from psycopg_pool import PoolTimeout
from fastapi.responses import JSONResponse

# Import routes
from auth import router as auth_router, validate_auth_config
from routes.user_auth import router as user_auth_router
from routes.user_library import router as user_library_router
from routes.games import router as games_router
from routes.genres import router as genres_router
from routes.platforms import router as platforms_router
from routes.developers import router as developers_router
from routes.publishers import router as publishers_router
from routes.stats import router as stats_router
from routes.modes import router as modes_router

@asynccontextmanager
async def lifespan(app: FastAPI):
    validate_auth_config()
    pool = database.create_pool(open_pool=False)
    database.pool = pool
    try:
        pool.open(wait=True, timeout=10)
        yield
    finally:
        pool.close()
        database.pool = None

# Disable the auto docs in production (Vercel) — they advertise the whole API
# surface to strangers. Local development keeps /docs, /redoc and /openapi.json.
_is_prod = bool(os.getenv("VERCEL"))

app = FastAPI(
    title="GAMEVERSE API",
    lifespan=lifespan,
    docs_url=None if _is_prod else "/docs",
    redoc_url=None if _is_prod else "/redoc",
    openapi_url=None if _is_prod else "/openapi.json",
)

@app.exception_handler(PoolTimeout)
@app.exception_handler(psycopg.Error)
async def database_error(request: Request, exc: Exception):
    _logger.error("Database failure on %s (%s)", request.url.path, type(exc).__name__)
    if isinstance(exc, psycopg.IntegrityError):
        return JSONResponse({"detail": "Change conflicts with existing data"}, status_code=409)
    if isinstance(exc, psycopg.DataError):
        return JSONResponse({"detail": "Invalid data supplied"}, status_code=422)
    return JSONResponse({"detail": "Database request failed"}, status_code=503)


@app.get("/health")
@app.get("/api/health")
async def health():
    return {
        "message": "GAMEVERSE API is running",
        "docs": "/docs"
    }
# Production serves the UI and API together. Additional origins are opt-in.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[v.strip() for v in os.getenv("GAMEVERSE_ALLOWED_ORIGINS", "").split(",") if v.strip()],
    allow_origin_regex=None if _is_prod else r"(?:null|https?://(?:localhost|127\.0\.0\.1)(?::\d+)?)",
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# HTTP response compression (gzip responses > 1 KB)
app.add_middleware(GZipMiddleware, minimum_size=1000)

@app.middleware("http")
async def add_timing_headers(request: Request, call_next):
    """Log request duration and pool stats in Server-Timing header (gated in production)."""
    start = _time.perf_counter()
    response = await call_next(request)
    elapsed_ms = (_time.perf_counter() - start) * 1000

    # Gate Server-Timing & pool internals behind development / non-prod to avoid public telemetry leaks
    if not _is_prod:
        path = request.url.path
        if path.startswith("/api/") or path.startswith("/admin/"):
            parts = [f'total;dur={elapsed_ms:.1f};desc="Total"']
            try:
                from database import pool as _pool
                if _pool and not _pool.closed:
                    stats = _pool.get_stats()
                    parts.append(f'pool_size;dur={stats.get("pool_size", 0)};desc="Pool Size"')
                    parts.append(f'pool_available;dur={stats.get("pool_available", 0)};desc="Pool Available"')
                    parts.append(f'requests_waiting;dur={stats.get("requests_waiting", 0)};desc="Requests Waiting"')
                    parts.append(f'requests_num;dur={stats.get("requests_num", 0)};desc="Total Requests"')
            except Exception:
                pass

            response.headers["Server-Timing"] = ", ".join(parts)
            _logger.info(
                "%s %s  %.1f ms  (pool: %s)",
                request.method,
                path,
                elapsed_ms,
                parts[1:] if len(parts) > 1 else "n/a",
            )

    return response

@app.middleware("http")
async def add_cache_headers(request, call_next):
    response = await call_next(request)
    path = request.url.path.lower()
    if path.startswith("/api/"):
        response.headers["Cache-Control"] = "private, no-store"
        return response
    if _is_prod:
        if path.endswith(('.js', '.css', '.woff2', '.png', '.jpg', '.jpeg', '.webp', '.svg')):
            # Allow caching of static assets in production (1 day + 7 day stale-while-revalidate)
            response.headers["Cache-Control"] = "public, max-age=86400, stale-while-revalidate=604800"
        elif path.endswith('.html') or path == '/':
            # Revalidate HTML so new deployments update immediately without redownloading static assets
            response.headers["Cache-Control"] = "no-cache"
    else:
        # Development: disable cache for rapid local iteration
        if path.endswith(('.html', '.js', '.css')) or path == '/':
            response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
            response.headers["Pragma"] = "no-cache"
            response.headers["Expires"] = "0"
    return response

# Include routes
app.include_router(auth_router)
app.include_router(user_auth_router)
app.include_router(user_library_router)
app.include_router(games_router)
app.include_router(genres_router)
app.include_router(platforms_router)
app.include_router(developers_router)
app.include_router(publishers_router)
app.include_router(stats_router)
app.include_router(modes_router)

# Mount static files and frontend (supports both public/ and frontend/)
_project_dir = os.path.dirname(_backend_dir)
frontend_path = os.path.join(_project_dir, "public")
if not os.path.exists(frontend_path):
    frontend_path = os.path.join(_project_dir, "frontend")

static_path = os.path.join(frontend_path, "static")

if os.path.exists(static_path):
    app.mount("/static", StaticFiles(directory=static_path), name="static")

if os.path.exists(frontend_path):
    app.mount("/", StaticFiles(directory=frontend_path, html=True), name="frontend")
