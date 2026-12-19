# GameVerse backend

[Setup](../README.md) covers the local environment. FastAPI serves the frontend and API through [main.py](../backend/main.py). [api/index.py](../api/index.py) is the serverless entry point. Run the local server from the repository root with `python -m uvicorn main:app --app-dir backend --reload`. Use [local API documentation](http://127.0.0.1:8000/docs) for request schemas.

## Database changes

The [migrations](../backend/migrations/) assume an existing GameVerse schema with catalog and user tables. On a new environment with that schema, apply them in numeric order.

1. `001_user_game_status.sql` updates personal status constraints.
2. `002_startup_objects.sql` provisions supporting database objects.
3. `003_unique_game_title.sql` enforces unique game titles after trimming, collapsing whitespace and lowercasing. Review conflicting titles before applying it. Distinct editions need distinct titles.

The [connection pool](../backend/database.py) hands out autocommit cursors. Use explicit transactions for related writes. Keep credentials in the server environment. Never put database credentials in static files.

## Catalog and editor

- `GET /api/games` returns total, page, limit and games. The default limit is 100 and the maximum is 500. Use `compact=true` to omit duplicate aliases. The query aggregates genres and platforms once for large unfiltered requests. Small and filtered requests retrieve tags for the selected page.
- `GET /api/games/{id}` includes story types, modes, developer, publisher and system requirements.
- `GET /api/games/form-options` requires an administrator and returns all six option lists in one call.
- Submit multipart form data to `POST /api/games` or `PUT /api/games/{id}`. Duplicate titles return HTTP 409. Updates preserve omitted story types and detailed description. Send `story_type_ids=[]` or `clear_detailed_description=true` to clear those fields deliberately. Other fields may need to be resubmitted.
- [Artwork inventory and import notes](../backend/catalog/README.md) describe the mapping from stored cover references to local assets.

## Sign-in and personal data

The app stores login state in session storage. A refresh preserves the current session. A fresh tab without inherited storage starts signed out. Browser tab restoration can restore session storage. Admin sessions have a two-hour limit and user sessions have a five-hour limit. Personal library data lives in PostgreSQL independently of the browser session.

Keep personal requests separate from the public catalog. Use the [personal library routes](../backend/routes/user_library.py) for per-user status, bookmarks, favorites and ratings. The [middleware](../backend/main.py) controls compression and response caching.

## Verification

From the repository root, with backend dependencies installed and PostgreSQL binaries on PATH, run these checks. The library suite starts a temporary PostgreSQL instance.

```sh
python -m unittest discover -s backend/tests -p test_user_library.py
python -m unittest discover -s backend/tests -p test_session_limits.py
node --test tests/*.test.cjs
```

For performance checks, measure both HTTP latency and PostgreSQL execution time. Compare representative full, compact, search, genre and detail reads with `EXPLAIN (ANALYZE, BUFFERS)` in a read-only transaction. Check index definitions and dependencies before retiring redundant indexes.
