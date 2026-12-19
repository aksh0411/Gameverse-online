import time
from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from database import get_db

router = APIRouter(prefix="/api/modes", tags=["Game Modes"])

_cache = None
_cache_time = 0
CACHE_TTL = 3600  # 1 hour in-memory cache

@router.get("")
def get_modes(db = Depends(get_db)):
    global _cache, _cache_time
    now = time.time()
    if _cache is not None and (now - _cache_time) < CACHE_TTL:
        return JSONResponse(
            content=_cache,
            headers={"Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800"}
        )
    db.execute("SELECT mode_id, mode_name, mode_id AS id, mode_name AS name FROM gamemodes ORDER BY mode_name")
    rows = db.fetchall()
    _cache = rows
    _cache_time = now
    return JSONResponse(
        content=rows,
        headers={"Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800"}
    )
