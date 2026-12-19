"""Import the reviewed GameVerse catalog batch. Default to a read-only check."""
import argparse
import json
from pathlib import Path
import re
import sys
import unicodedata

import psycopg
from psycopg.types.json import Jsonb

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from database import conninfo


def normalized(value):
    return re.sub(r"[^a-z0-9]", "", unicodedata.normalize("NFKD", value.casefold()))


def validate(condition, message):
    if not condition:
        raise ValueError(message)


def run(apply):
    games = json.loads((HERE / "games_200.json").read_text(encoding="utf8"))
    fixes = json.loads((HERE / "cover_corrections.json").read_text(encoding="utf8"))
    validate(len(games) == 200 and len({g["steam_id"] for g in games}) == 200, "Expected 200 games")
    validate(len({g["cover"] for g in games + fixes}) == len(games + fixes), "Duplicate artwork")
    titles = {normalized(g["name"]) for g in games}
    validate(len(titles) == 200, "Duplicate titles")
    for g in games:
        validate(f"/steam/apps/{g['steam_id']}/" in g["cover"], g["name"])
    with psycopg.connect(conninfo, prepare_threshold=None) as conn:
        if not apply:
            conn.execute("SET TRANSACTION READ ONLY")
        conn.execute("SET LOCAL lock_timeout = '4s'")
        conn.execute("SET LOCAL statement_timeout = '30s'")
        if apply:
            conn.execute("LOCK TABLE games, developers, publishers IN SHARE ROW EXCLUSIVE MODE")
        original = {i: (n, u) for i, n, u in conn.execute("SELECT game_id, game_name, cover_image FROM games")}
        duplicates = [n for n, u in original.values() if normalized(n) in titles]
        if len(duplicates) == 200 and all((g["name"], g["cover"]) in original.values() for g in games):
            print("All 200 games already present. No changes.")
            return
        validate(not duplicates, f"Existing titles: {duplicates}")
        validate(not {u for n, u in original.values()}.intersection(g["cover"] for g in games),
                 "Existing cover matches a proposed game")
        for f in fixes:
            validate(original.get(f["id"]) == (f["name"], f["previous"]), f"Changed record {f['id']}")
        relations = [
            ("genres", "genre", "gamegenres", "genres"),
            ("platforms", "platform", "gameplatforms", "platforms"),
            ("gamemodes", "mode", "gamemodesrelation", "modes"),
        ]
        for table, field, _, key in relations:
            labels = [r[0] for r in conn.execute(f"SELECT {field}_name FROM {table}")]
            requested = {label for g in games for label in g[key]}
            validate(all(labels.count(label) == 1 for label in requested), f"Unknown or ambiguous {key}")
        print(f"Checked {len(original)} existing records, {len(games)} additions and {len(fixes)} cover changes")
        if not apply:
            return
        conn.execute("""
            CREATE TEMP TABLE gv_batch ON COMMIT DROP AS
            SELECT * FROM jsonb_to_recordset(%s) AS b(
                steam_id int, name text, developer text, publisher text, release_date date,
                rating numeric, price numeric, free boolean, summary text, genres text[],
                modes text[], platforms text[], cover text
            )
        """, [Jsonb(games)])
        for field in ("developer", "publisher"):
            conn.execute(f"""
                INSERT INTO {field}s ({field}_name)
                SELECT min(b.{field}) FROM gv_batch b
                WHERE NOT EXISTS (SELECT FROM {field}s d WHERE lower(d.{field}_name) = lower(b.{field}))
                GROUP BY lower(b.{field})
            """)
        added = conn.execute("""
            INSERT INTO games (game_name, developer_id, publisher_id, release_date, rating, price,
                               is_free_to_play, description, cover_image, play_status, is_bookmarked, is_favorited)
            SELECT name, (SELECT min(developer_id) FROM developers WHERE lower(developer_name)=lower(b.developer)),
                   (SELECT min(publisher_id) FROM publishers WHERE lower(publisher_name)=lower(b.publisher)),
                   release_date, rating, price, free, summary, cover, 'not_started', false, false
            FROM gv_batch b ORDER BY name
            RETURNING game_id, game_name
        """).fetchall()
        validate(len(added) == len(games), "Incomplete catalog import")
        for table, field, link, key in relations:
            result = conn.execute(f"""
                INSERT INTO {link} (game_id, {field}_id)
                SELECT g.game_id, d.{field}_id FROM gv_batch b
                JOIN games g ON g.game_name = b.name
                JOIN {table} d ON d.{field}_name = ANY(b.{key})
            """)
            validate(result.rowcount == sum(len(g[key]) for g in games), f"Incomplete {key}")
        updated = conn.execute("""
            UPDATE games g SET cover_image = f.cover
            FROM jsonb_to_recordset(%s) AS f(id int, previous text, cover text)
            WHERE g.game_id = f.id AND g.cover_image = f.previous
        """, [Jsonb(fixes)])
        validate(updated.rowcount == len(fixes), "Incomplete cover updates")
        total = conn.execute("SELECT count(*) FROM games").fetchone()[0]
        validate(total == len(original) + len(games), "Unexpected catalog size")
    print(f"Committed {len(added)} games and {len(fixes)} cover changes. Total {total}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    run(parser.parse_args().apply)
