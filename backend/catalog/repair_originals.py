"""Review or apply verified corrections to the original public games."""
import argparse
import json
from pathlib import Path
import sys

from psycopg import connect
from psycopg.types.json import Jsonb

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from database import conninfo

# All SQL identifiers are fixed here. The catalog file contains values only.
LINKS = {
    'genres': ('gamegenres', 'genres', 'genre_id', 'genre_name'),
    'platforms': ('gameplatforms', 'platforms', 'platform_id', 'platform_name'),
    'modes': ('gamemodesrelation', 'gamemodes', 'mode_id', 'mode_name'),
    'story': ('gamestory', 'storytypes', 'story_id', 'story_type'),
}
SPECS = ['operating_system'] + [
    f'{tier}_{part}' for tier in ('minimum', 'recommended')
    for part in ('cpu', 'gpu', 'ram', 'storage')
]
FIELDS = ['price', 'game_engine', 'detailed_description']


def plan(records, current):
    changes = []
    seen = set()
    for item in records:
        key = item['id']
        if type(key) is not int or not 1 <= key <= 200 or key in seen:
            raise ValueError(f'Unexpected ID {key}')
        seen.add(key)
        row = current[key]
        if row['game_name'] != item['title'] or not item['sources']:
            raise ValueError(f'Check identity and sources for {key}')
        pending = {'game_id': key}
        for field, (previous, updated) in item.get('changes', {}).items():
            # Guild Wars 2's copied recommendation is below its published minimum.
            stale_copy = key == 193 and field in ('recommended_cpu', 'recommended_gpu', 'recommended_ram')
            if field not in FIELDS + SPECS or (updated is None and not stale_copy) or updated == '':
                raise ValueError(f'Invalid change for {key} {field}')
            if row[field] == updated:
                continue
            if row[field] != previous:
                raise ValueError(f'Conflicting edit for {key} {field}')
            pending[field] = updated
        for group, additions in item.get('add', {}).items():
            if group not in LINKS or len(set(additions)) != len(additions):
                raise ValueError(f'Invalid group for {key} {group}')
            missing = sorted(set(additions) - set(row[group]))
            if missing:
                if row[group] and group != 'platforms':
                    raise ValueError(f'Check new labels for {key} {group}')
                pending[group] = missing
        if len(pending) > 1:
            changes.append(pending)
    return changes


def read_rows(db):
    groups = ', '.join(
        f'ARRAY(SELECT {label} FROM {link} JOIN {lookup} USING ({pk}) '
        f'WHERE game_id=g.game_id) AS {alias}'
        for alias, (link, lookup, pk, label) in LINKS.items()
    )
    result = db.execute(f"""
        SELECT to_jsonb(t) FROM (
            SELECT g.game_id, g.game_name, {', '.join(FIELDS + SPECS)}, {groups}
            FROM games g JOIN systemrequirements s USING (game_id)
            WHERE g.game_id BETWEEN 1 AND 200
        ) t
    """).fetchall()
    rows = {r['game_id']: r for r, in result}
    if len(result) != 200 or len(rows) != 200:
        raise ValueError('Expected one requirements record per game')
    return rows


def apply_changes(db, changes):
    for table, fields in [('games', FIELDS), ('systemrequirements', SPECS)]:
        subset = [row for row in changes if any(k in row for k in fields)]
        if not subset:
            continue
        assignments = ', '.join(
            f"{k}=CASE WHEN entry ? '{k}' THEN p.{k} ELSE t.{k} END" for k in fields
        )
        db.execute(f"""
            UPDATE {table} AS t SET {assignments}
            FROM jsonb_array_elements(%s) AS entries(entry)
            CROSS JOIN LATERAL jsonb_populate_record(NULL::{table}, entry) AS p
            WHERE t.game_id=p.game_id AND t.game_id BETWEEN 1 AND 200
        """, [Jsonb(subset)])
    for group, (link, lookup, pk, label) in LINKS.items():
        pairs = [dict(game_id=row['game_id'], name=name)
                 for row in changes for name in row.get(group, [])]
        if not pairs:
            continue
        inserted = db.execute(f"""
            INSERT INTO {link} (game_id, {pk})
            SELECT p.game_id, d.{pk} FROM jsonb_to_recordset(%s) AS p(game_id int, name text)
            JOIN {lookup} d ON d.{label}=p.name WHERE p.game_id BETWEEN 1 AND 200
        """, [Jsonb(pairs)])
        if inserted.rowcount != len(pairs):
            raise ValueError(f'Check {group} lookup values')


def run(apply):
    records = json.loads((HERE / 'original_corrections.json').read_text(encoding='utf8'))
    with connect(conninfo) as db:
        if apply:
            db.execute("SET LOCAL lock_timeout = '5s'")
            db.execute("LOCK TABLE games, systemrequirements, gamegenres, gameplatforms, "
                       "gamemodesrelation, gamestory IN SHARE ROW EXCLUSIVE MODE")
        else:
            db.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        changes = plan(records, read_rows(db))
        print('Pending games', len(changes))
        print('Hardware updates', sum(any(f in r for f in SPECS) for r in changes))
        print('Catalog updates', sum(any(f in r for f in FIELDS) for r in changes))
        print('Added links', {k: sum(len(r.get(k, [])) for r in changes) for k in LINKS})
        if not apply or not changes:
            return
        apply_changes(db, changes)
        if plan(records, read_rows(db)):
            raise ValueError('Verification failed, rolling back')
    print('Committed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    run(parser.parse_args().apply)
