"""Fill missing catalog fields on the 200 imported games. Dry run by default."""
import argparse
import json
from pathlib import Path
import sys

from psycopg import connect
from psycopg.types.json import Jsonb

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from database import conninfo


def batch():
    source = json.loads((HERE / 'games_200.json').read_text(encoding='utf8'))
    details = json.loads((HERE / 'details_200.json').read_text(encoding='utf8'))
    by_id = {item['steam_id']: item for item in details}
    if len(source) != 200 or len(details) != 200 or len(by_id) != 200:
        raise ValueError('Expected 200 unique app IDs')
    rows = []
    for game in source:
        item = by_id[game['steam_id']]
        if item['name'] != game['name'] or not item['requirements'] or not item['overview'].strip():
            raise ValueError(game['name'])
        rows.append(dict(name=item['name'], summary=game['summary'], engine=item['engine'],
                         details=game['summary'] + '\n\n' + item['overview'],
                         story=item['story'], specs=item['requirements']))
    return rows


def run(apply):
    rows = batch()
    with connect(conninfo) as db:
        if apply:
            db.execute("SET LOCAL lock_timeout = '5s'")
            db.execute("LOCK TABLE games, gamestory, systemrequirements IN SHARE ROW EXCLUSIVE MODE")
        else:
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        query = """
            WITH batch AS (
                SELECT g.game_id, b.engine, b.details, s.story_id, b.specs
                FROM jsonb_to_recordset(%s) AS b(name text, summary text, engine text,
                                                 details text, story text, specs jsonb)
                JOIN games g ON g.game_name=b.name AND g.description=b.summary
                JOIN storytypes s ON s.story_type=b.story
                WHERE g.game_id BETWEEN 202 AND 401
            )
        """

        def execute(sql):
            return db.execute(query + sql, [Jsonb(rows)])

        count = execute("SELECT count(*), count(DISTINCT game_id) FROM batch").fetchone()
        if count != (200, 200):
            raise ValueError(f'Batch mismatch {count}. Check titles, summaries and story labels.')
        pending = """
            SELECT count(*) FILTER (WHERE game_engine IS NULL AND b.engine IS NOT NULL),
                   count(*) FILTER (WHERE detailed_description IS NULL),
                   count(*) FILTER (WHERE NOT EXISTS (SELECT FROM gamestory WHERE game_id=b.game_id)),
                   count(*) FILTER (WHERE NOT EXISTS (SELECT FROM systemrequirements WHERE game_id=b.game_id))
            FROM batch b JOIN games USING (game_id)
        """
        print('Missing and available (engine, overview, story, requirements)', execute(pending).fetchone())
        if not apply:
            return
        execute("""
            UPDATE games g SET game_engine=coalesce(g.game_engine,b.engine),
                detailed_description=coalesce(g.detailed_description,b.details)
            FROM batch b WHERE g.game_id=b.game_id
              AND (g.detailed_description IS NULL OR (g.game_engine IS NULL AND b.engine IS NOT NULL))
        """)
        execute("""
            INSERT INTO gamestory (game_id,story_id)
            SELECT game_id,story_id FROM batch b
            WHERE NOT EXISTS (SELECT FROM gamestory WHERE game_id=b.game_id)
        """)
        execute("""
            INSERT INTO systemrequirements (game_id, operating_system, minimum_cpu, minimum_gpu,
                minimum_ram, minimum_storage, recommended_cpu, recommended_gpu,
                recommended_ram, recommended_storage)
            SELECT game_id, specs->>'operating_system', specs->>'minimum_cpu', specs->>'minimum_gpu',
                specs->>'minimum_ram', specs->>'minimum_storage', specs->>'recommended_cpu',
                specs->>'recommended_gpu', specs->>'recommended_ram', specs->>'recommended_storage'
            FROM batch b WHERE NOT EXISTS (SELECT FROM systemrequirements WHERE game_id=b.game_id)
        """)
        if any(execute(pending).fetchone()):
            raise ValueError('Incomplete import, rolling back')
    print('Committed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    run(parser.parse_args().apply)
