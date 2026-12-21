from typing import Optional
from decimal import Decimal
from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form
from database import get_db
from auth import get_current_admin
import os
import json
import base64
from contextlib import contextmanager
from psycopg.errors import UniqueViolation

from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
import re
from PIL import Image, ImageOps
from pydantic import BaseModel


MAX_COVER_BYTES = 5 * 1024 * 1024
COVER_DIR = Path(__file__).resolve().parents[2] / "public/static/images"


def process_cover_image(cover_image: Optional[UploadFile], cover_image_url: Optional[str]) -> Optional[str]:
    if not cover_image or not cover_image.filename:
        url = (cover_image_url or "").strip()
        if not url:
            return None
        try:
            parsed = urlsplit(url)
            if len(url) <= 2048 and parsed.scheme in ("https", "http") and parsed.hostname:
                return url
        except ValueError:
            pass
        if re.fullmatch(r"(?:/?static/images/)?[\w -]+\.(?:jpe?g|png|webp)", url, re.I):
            return url
        raise HTTPException(422, "Use an HTTP(S) cover URL or a local image filename")

    raw = cover_image.file.read(MAX_COVER_BYTES + 1)
    if len(raw) > MAX_COVER_BYTES:
        raise HTTPException(413, "Cover image exceeds 5 MiB")
    try:
        with Image.open(BytesIO(raw), formats=("JPEG", "PNG", "WEBP")) as source:
            if source.width * source.height > 16_000_000 or getattr(source, 'is_animated', False):
                raise HTTPException(422, "Use a still image up to 16 megapixels")
            image = ImageOps.exif_transpose(source).convert("RGB")
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, "Use a valid JPEG, PNG or WebP image") from exc

    image.thumbnail((1200, 1800), Image.Resampling.LANCZOS)
    filename = f"{uuid4().hex}.webp"
    if not os.getenv("VERCEL"):
        try:
            COVER_DIR.mkdir(parents=True, exist_ok=True)
            image.save(COVER_DIR / filename, format="WEBP", quality=88)
            return f"/static/images/{filename}"
        except OSError:
            pass
    # Serverless deployments cannot persist files in the static asset folder.
    image.thumbnail((600, 900), Image.Resampling.LANCZOS)
    buf = BytesIO()
    image.save(buf, format="WEBP", quality=82)
    return "data:image/webp;base64," + base64.b64encode(buf.getvalue()).decode("ascii")

def parse_ids(raw: str) -> list[int]:
    try:
        values = json.loads(raw)
    except ValueError as exc:
        raise HTTPException(422, "Invalid list of IDs") from exc
    if not isinstance(values, list) or any(type(v) is not int or v < 1 for v in values):
        raise HTTPException(422, "Expected a list of positive IDs")
    return list(dict.fromkeys(values))


def parse_requirements(raw: str) -> dict:
    try:
        values = json.loads(raw)
    except ValueError as exc:
        raise HTTPException(422, "Invalid system requirements") from exc
    if not isinstance(values, dict) or any(isinstance(v, (list, dict)) for v in values.values()):
        raise HTTPException(422, "Expected system requirements as an object")
    return values


router = APIRouter(prefix="/api/games", tags=["Games"])

@router.get("")
def get_games(
    search: Optional[str] = None,
    genre: Optional[str] = None,
    platform: Optional[str] = None,
    status: Optional[str] = None,
    bookmarked: Optional[bool] = None,
    favorited: Optional[bool] = None,
    page: int = Query(1, ge=1),
    limit: int = Query(100, ge=1, le=500),
    compact: bool = False,
    db = Depends(get_db)
):
    offset = (page - 1) * limit
    
    # Aggregate each relationship once instead of scanning it for each game.
    aliases = "" if compact else """
        g.game_id AS id, g.game_name AS name, g.game_engine AS engine,
        d.developer_name AS developer, p.publisher_name AS publisher,
    """
    # For small or selective pages, defer tag lookups until after LIMIT.
    selective = limit <= 100 or any(v is not None for v in
                                     (search, genre, platform, status, bookmarked, favorited))
    joins = "" if selective else """
        LEFT JOIN (
            SELECT game_id, array_agg(genre_name ORDER BY genre_id) AS genres
            FROM gamegenres JOIN genres USING (genre_id) GROUP BY game_id
        ) tags USING (game_id)
        LEFT JOIN (
            SELECT game_id, array_agg(platform_name ORDER BY platform_id) AS platforms
            FROM gameplatforms JOIN platforms USING (platform_id) GROUP BY game_id
        ) systems USING (game_id)
    """
    tags = """
        ARRAY(SELECT genre_name FROM gamegenres JOIN genres USING (genre_id)
              WHERE game_id = g.game_id ORDER BY genre_id) AS genres,
        ARRAY(SELECT platform_name FROM gameplatforms JOIN platforms USING (platform_id)
              WHERE game_id = g.game_id ORDER BY platform_id) AS platforms
    """ if selective else """
        coalesce(tags.genres, '{}') AS genres, coalesce(systems.platforms, '{}') AS platforms
    """
    query = f"""
        SELECT count(*) OVER() AS match_count, g.game_id, g.game_name, {aliases}
               g.description, g.release_date, g.rating, g.price, g.is_free_to_play,
               g.play_status, g.is_bookmarked, g.is_favorited, g.cover_image,
               g.game_engine, d.developer_name, p.publisher_name,
               {tags}
        FROM games g
        LEFT JOIN developers d USING (developer_id)
        LEFT JOIN publishers p USING (publisher_id)
        {joins}
        WHERE true
    """
    params = []
    
    if search:
        query += """ AND (
            g.game_name ILIKE %s
            OR EXISTS (
                SELECT 1 FROM gamegenres gg 
                JOIN genres gn ON gg.genre_id = gn.genre_id 
                WHERE gg.game_id = g.game_id AND gn.genre_name ILIKE %s
            )
            OR EXISTS (
                SELECT 1 FROM gameplatforms gp 
                JOIN platforms pl ON gp.platform_id = pl.platform_id 
                WHERE gp.game_id = g.game_id AND pl.platform_name ILIKE %s
            )
            OR d.developer_name ILIKE %s
        )"""
        s_param = f"%{search}%"
        params.extend([s_param, s_param, s_param, s_param])
    
    if status:
        query += " AND g.play_status = %s"
        params.append(status)
        
    if bookmarked is not None:
        query += " AND g.is_bookmarked = %s"
        params.append(bookmarked)
        
    if favorited is not None:
        query += " AND g.is_favorited = %s"
        params.append(favorited)
        
    if genre:
        query += """ AND EXISTS (
            SELECT 1 FROM gamegenres gg 
            JOIN genres gn ON gg.genre_id = gn.genre_id 
            WHERE gg.game_id = g.game_id AND gn.genre_name ILIKE %s
        )"""
        params.append(f"%{genre}%")
        
    if platform:
        query += """ AND EXISTS (
            SELECT 1 FROM gameplatforms gp 
            JOIN platforms pl ON gp.platform_id = pl.platform_id 
            WHERE gp.game_id = g.game_id AND pl.platform_name ILIKE %s
        )"""
        params.append(f"%{platform}%")
        
    page_sql = query + " ORDER BY g.game_id DESC LIMIT %s OFFSET %s"
    
    db.execute(page_sql, [*params, limit, offset])
    games = db.fetchall()
    total = 0
    for game in games:
        total = game.pop("match_count")
    if not games and offset:
        # An out-of-range page has no row carrying the window count.
        db.execute("SELECT count(*) AS total FROM (" + query + ") AS matches", params)
        total = db.fetchone()["total"]

    return {
        "total": total,
        "page": page,
        "limit": limit,
        "games": games
    }

@router.get("/form-options")
def form_options(admin: str = Depends(get_current_admin), db=Depends(get_db)):
    """Load all editor choices from one consistent snapshot."""
    db.execute("""
        SELECT
          (SELECT json_agg(d ORDER BY name) FROM (SELECT developer_id id, developer_name name FROM developers) d) developers,
          (SELECT json_agg(p ORDER BY name) FROM (SELECT publisher_id id, publisher_name name FROM publishers) p) publishers,
          (SELECT json_agg(g ORDER BY name) FROM (SELECT genre_id id, genre_name name FROM genres) g) genres,
          (SELECT json_agg(p ORDER BY name) FROM (SELECT platform_id id, platform_name name FROM platforms) p) platforms,
          (SELECT json_agg(m ORDER BY name) FROM (SELECT mode_id id, mode_name name FROM gamemodes) m) modes,
          (SELECT json_agg(s ORDER BY name) FROM (SELECT story_id id, story_type name FROM storytypes) s) stories
    """)
    return {k: v or [] for k, v in db.fetchone().items()}


@contextmanager
def catalog_write(db, title, game_id=None):
    name = " ".join(title.split())
    if not name:
        raise HTTPException(422, "Enter a game title.")
    duplicate = "This game is already in the catalog. Edit the existing entry instead."
    try:
        with db.connection.transaction():
            # Reject before processing uploads. The unique index covers concurrent requests.
            db.execute("""
                SELECT game_id FROM games
                WHERE lower(btrim(regexp_replace(game_name, '[[:space:]]+', ' ', 'g'))) = lower(%s)
                AND game_id IS DISTINCT FROM %s
            """, [name, game_id])
            if db.fetchone():
                raise HTTPException(409, duplicate)
            yield name
    except UniqueViolation as exc:
        if exc.diag.constraint_name == "games_normalized_title_key":
            raise HTTPException(409, duplicate) from exc
        raise


@router.get("/{game_id}")
def get_game(game_id: int, db = Depends(get_db)):
    db.execute("""
        SELECT g.*,
            (SELECT row_to_json(d) FROM (
                SELECT developer_id, developer_name, country, founded_year FROM developers
                WHERE developer_id = g.developer_id
            ) d) AS developer,
            (SELECT row_to_json(p) FROM (
                SELECT publisher_id, publisher_name, country FROM publishers
                WHERE publisher_id = g.publisher_id
            ) p) AS publisher,
            ARRAY(SELECT genre_name FROM genres JOIN gamegenres USING (genre_id)
                  WHERE game_id = g.game_id) AS genres,
            ARRAY(SELECT platform_name FROM platforms JOIN gameplatforms USING (platform_id)
                  WHERE game_id = g.game_id) AS platforms,
            ARRAY(SELECT mode_name FROM gamemodes JOIN gamemodesrelation USING (mode_id)
                  WHERE game_id = g.game_id) AS modes,
            ARRAY(SELECT story_type FROM storytypes JOIN gamestory USING (story_id)
                  WHERE game_id = g.game_id) AS story_types,
            (SELECT row_to_json(sr) FROM (
                SELECT operating_system, minimum_cpu, minimum_gpu, minimum_ram, minimum_storage,
                       recommended_cpu, recommended_gpu, recommended_ram, recommended_storage
                FROM systemrequirements WHERE game_id = g.game_id LIMIT 1
            ) sr) AS system_requirements
        FROM games g WHERE g.game_id = %s
    """, [game_id])
    game = db.fetchone()
    if not game:
        raise HTTPException(status_code=404, detail="Game not found")
    sys_req = game["system_requirements"]

    # Populate aliases and flattened fields for frontend convenience
    game['id'] = game.get('game_id')
    game['name'] = game.get('game_name')
    game['engine'] = game.get('game_engine')
    if game.get('developer'):
        game['developer']['name'] = game['developer'].get('developer_name')
        game['developer']['id'] = game['developer'].get('developer_id')
    if game.get('publisher'):
        game['publisher']['name'] = game['publisher'].get('publisher_name')
        game['publisher']['id'] = game['publisher'].get('publisher_id')
    if sys_req:
        for k, v in sys_req.items():
            if k not in game:
                game[k] = v

    return game

def catalog_price(price: Optional[Decimal], free: Optional[bool]):
    if free:
        if price is not None and price != 0:
            raise HTTPException(422, "Free-to-play games cannot have a price.")
        return Decimal(0)
    if price is None and free is None:
        return None  # Older clients may omit pricing altogether.
    if price is None or not price.is_finite() or price <= 0 or price.as_tuple().exponent < -2:
        raise HTTPException(422, "Enter a positive USD price with at most two decimal places.")
    return price


@router.post("")
def create_game(
    game_name: str = Form(...),
    description: Optional[str] = Form(None),
    detailed_description: Optional[str] = Form(None),
    developer_id: Optional[int] = Form(None),
    publisher_id: Optional[int] = Form(None),
    release_date: Optional[str] = Form(None),
    rating: Optional[float] = Form(None),
    price: Optional[Decimal] = Form(None),
    is_free_to_play: Optional[bool] = Form(None),
    play_status: str = Form('not_started'),
    is_bookmarked: bool = Form(False),
    is_favorited: bool = Form(False),
    game_engine: Optional[str] = Form(None),
    genre_ids: str = Form("[]"),
    platform_ids: str = Form("[]"),
    mode_ids: str = Form("[]"),
    story_type_ids: str = Form("[]"),
    sys_req: str = Form("{}"),
    cover_image: Optional[UploadFile] = File(None),
    cover_image_url: Optional[str] = Form(None),
    admin: str = Depends(get_current_admin),
    db = Depends(get_db)
):
    price = catalog_price(price, is_free_to_play)
    is_free_to_play = bool(is_free_to_play)
    with catalog_write(db, game_name) as game_name:
        # Handle image upload safely across both local and serverless read-only environments
        image_path = process_cover_image(cover_image, cover_image_url)

        # Insert game
        query = """
            INSERT INTO games (
                game_name, description, detailed_description, developer_id, publisher_id, release_date,
                rating, price, is_free_to_play, play_status, is_bookmarked,
                is_favorited, game_engine, cover_image
            ) VALUES (
                %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s
            ) RETURNING game_id
        """

        # handle empty string for release_date
        rd = release_date if release_date else None

        db.execute(query, [
            game_name, description, detailed_description, developer_id, publisher_id, rd,
            rating, price, is_free_to_play, play_status, is_bookmarked,
            is_favorited, game_engine, image_path
        ])

        game_id = db.fetchone()['game_id']

        # Insert junction tables
        g_ids = parse_ids(genre_ids)
        for gid in g_ids:
            db.execute("INSERT INTO gamegenres (game_id, genre_id) VALUES (%s, %s)", [game_id, gid])

        p_ids = parse_ids(platform_ids)
        for pid in p_ids:
            db.execute("INSERT INTO gameplatforms (game_id, platform_id) VALUES (%s, %s)", [game_id, pid])

        m_ids = parse_ids(mode_ids)
        for mid in m_ids:
            db.execute("INSERT INTO gamemodesrelation (game_id, mode_id) VALUES (%s, %s)", [game_id, mid])

        st_ids = parse_ids(story_type_ids)
        for stid in st_ids:
            db.execute("INSERT INTO gamestory (game_id, story_id) VALUES (%s, %s)", [game_id, stid])

        # Insert system requirements
        sr = parse_requirements(sys_req)
        if sr:
            db.execute("""
                INSERT INTO systemrequirements (
                    game_id, operating_system, minimum_cpu, minimum_gpu, minimum_ram, minimum_storage,
                    recommended_cpu, recommended_gpu, recommended_ram, recommended_storage
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """, [
                game_id, sr.get('operating_system'), sr.get('minimum_cpu'), sr.get('minimum_gpu'),
                sr.get('minimum_ram'), sr.get('minimum_storage'), sr.get('recommended_cpu'),
                sr.get('recommended_gpu'), sr.get('recommended_ram'), sr.get('recommended_storage')
            ])

    return {"message": "Game created successfully", "game_id": game_id}

@router.put("/{game_id}")
def update_game(
    game_id: int,
    game_name: str = Form(...),
    description: Optional[str] = Form(None),
    clear_detailed_description: bool = Form(False),
    detailed_description: Optional[str] = Form(None),
    developer_id: Optional[int] = Form(None),
    publisher_id: Optional[int] = Form(None),
    release_date: Optional[str] = Form(None),
    rating: Optional[float] = Form(None),
    price: Optional[Decimal] = Form(None),
    is_free_to_play: Optional[bool] = Form(None),
    play_status: str = Form('not_started'),
    is_bookmarked: bool = Form(False),
    is_favorited: bool = Form(False),
    game_engine: Optional[str] = Form(None),
    genre_ids: str = Form("[]"),
    platform_ids: str = Form("[]"),
    mode_ids: str = Form("[]"),
    story_type_ids: Optional[str] = Form(None),
    sys_req: str = Form("{}"),
    cover_image: Optional[UploadFile] = File(None),
    cover_image_url: Optional[str] = Form(None),
    admin: str = Depends(get_current_admin),
    db = Depends(get_db)
):
    with catalog_write(db, game_name, game_id) as game_name:
        db.execute("SELECT cover_image, detailed_description, price, is_free_to_play FROM games WHERE game_id = %s FOR UPDATE", [game_id])
        existing = db.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Game not found")

        if price is None and is_free_to_play is None:
            price = existing["price"]
            is_free_to_play = existing["is_free_to_play"]
        else:
            if is_free_to_play is None:
                is_free_to_play = existing["is_free_to_play"]
            price = catalog_price(price, is_free_to_play)
        if clear_detailed_description:
            detailed_description = None
        elif detailed_description is None:
            detailed_description = existing['detailed_description']
        image_path = existing['cover_image']

        # Existing covers can be server-generated inline images.
        new_url = None if cover_image_url == image_path else cover_image_url
        new_image = process_cover_image(cover_image, new_url)
        if new_image:
            image_path = new_image

        rd = release_date if release_date else None

        db.execute("""
            UPDATE games SET
                game_name=%s, description=%s, detailed_description=%s, developer_id=%s, publisher_id=%s, release_date=%s,
                rating=%s, price=%s, is_free_to_play=%s, play_status=%s, is_bookmarked=%s,
                is_favorited=%s, game_engine=%s, cover_image=%s
            WHERE game_id = %s
        """, [
            game_name, description, detailed_description, developer_id, publisher_id, rd,
            rating, price, is_free_to_play, play_status, is_bookmarked,
            is_favorited, game_engine, image_path, game_id
        ])

        # Delete junctions
        db.execute("DELETE FROM gamegenres WHERE game_id = %s", [game_id])
        db.execute("DELETE FROM gameplatforms WHERE game_id = %s", [game_id])
        db.execute("DELETE FROM gamemodesrelation WHERE game_id = %s", [game_id])
        if story_type_ids is not None:
            db.execute("DELETE FROM gamestory WHERE game_id = %s", [game_id])

        # Re-insert junctions
        g_ids = parse_ids(genre_ids)
        for gid in g_ids:
            db.execute("INSERT INTO gamegenres (game_id, genre_id) VALUES (%s, %s)", [game_id, gid])

        p_ids = parse_ids(platform_ids)
        for pid in p_ids:
            db.execute("INSERT INTO gameplatforms (game_id, platform_id) VALUES (%s, %s)", [game_id, pid])

        m_ids = parse_ids(mode_ids)
        for mid in m_ids:
            db.execute("INSERT INTO gamemodesrelation (game_id, mode_id) VALUES (%s, %s)", [game_id, mid])

        st_ids = parse_ids(story_type_ids or "[]")
        for stid in st_ids:
            db.execute("INSERT INTO gamestory (game_id, story_id) VALUES (%s, %s)", [game_id, stid])

        # Upsert system requirements safely without pkey collision
        sr = parse_requirements(sys_req)
        if sr:
            db.execute("SELECT requirement_id FROM systemrequirements WHERE game_id = %s", [game_id])
            existing_sr = db.fetchone()
            if existing_sr:
                db.execute("""
                    UPDATE systemrequirements SET
                        operating_system=%s, minimum_cpu=%s, minimum_gpu=%s, minimum_ram=%s, minimum_storage=%s,
                        recommended_cpu=%s, recommended_gpu=%s, recommended_ram=%s, recommended_storage=%s
                    WHERE game_id = %s
                """, [
                    sr.get('operating_system'), sr.get('minimum_cpu'), sr.get('minimum_gpu'),
                    sr.get('minimum_ram'), sr.get('minimum_storage'), sr.get('recommended_cpu'),
                    sr.get('recommended_gpu'), sr.get('recommended_ram'), sr.get('recommended_storage'),
                    game_id
                ])
            else:
                db.execute("""
                    INSERT INTO systemrequirements (
                        game_id, operating_system, minimum_cpu, minimum_gpu, minimum_ram, minimum_storage,
                        recommended_cpu, recommended_gpu, recommended_ram, recommended_storage
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """, [
                    game_id, sr.get('operating_system'), sr.get('minimum_cpu'), sr.get('minimum_gpu'),
                    sr.get('minimum_ram'), sr.get('minimum_storage'), sr.get('recommended_cpu'),
                    sr.get('recommended_gpu'), sr.get('recommended_ram'), sr.get('recommended_storage')
                ])

    return {"message": "Game updated successfully"}

class GameStatusUpdate(BaseModel):
    play_status: Optional[str] = None
    is_bookmarked: Optional[bool] = None
    is_favorited: Optional[bool] = None

@router.patch("/{game_id}/status")
def update_game_status(
    game_id: int, 
    status_update: GameStatusUpdate,
    admin: str = Depends(get_current_admin),
    db = Depends(get_db)
):
    db.execute("""
        UPDATE games SET play_status = COALESCE(%s, play_status),
            is_bookmarked = COALESCE(%s, is_bookmarked),
            is_favorited = COALESCE(%s, is_favorited)
        WHERE game_id = %s RETURNING game_id
    """, [status_update.play_status, status_update.is_bookmarked,
          status_update.is_favorited, game_id])
    if not db.fetchone():
        raise HTTPException(status_code=404, detail="Game not found")
    return {"message": "Status updated successfully"}


@router.delete("/{game_id}")
def delete_game(
    game_id: int,
    admin: str = Depends(get_current_admin),
    db = Depends(get_db)
):
    conn = db.connection
    with conn.transaction():
        db.execute("SELECT cover_image FROM games WHERE game_id = %s", [game_id])
        existing = db.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Game not found")

        db.execute("DELETE FROM gamegenres WHERE game_id = %s", [game_id])
        db.execute("DELETE FROM gameplatforms WHERE game_id = %s", [game_id])
        db.execute("DELETE FROM gamemodesrelation WHERE game_id = %s", [game_id])
        db.execute("DELETE FROM gamestory WHERE game_id = %s", [game_id])
        db.execute("DELETE FROM systemrequirements WHERE game_id = %s", [game_id])
        db.execute("DELETE FROM games WHERE game_id = %s", [game_id])

    # Delete image if exists
    # In a real app we might want to clean this up, but it's optional for now

    return {"message": "Game deleted successfully"}
