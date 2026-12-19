"""Exercise fixed login deadlines without contacting an auth provider."""
import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import auth


class DeadlineTests(unittest.TestCase):
    def test_legacy_admin_lifetime_is_capped(self):
        token = auth.create_access_token({"sub": "fixture"}, timedelta(days=1))
        claims = auth.decode_admin_token(token)
        self.assertEqual(claims["exp"] - claims["iat"], 7200)

    def test_refreshed_access_tokens_keep_original_deadline(self):
        creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials="fixture")
        now = datetime.now(timezone.utc)
        claims = {"sub": "fixture", "session_id": "fixture-session", "iat": int(now.timestamp())}
        db = Mock()
        with patch.object(auth, "_peek_unverified_claims", return_value=claims), \
                patch.object(auth, "decode_supabase_token", return_value=claims):
            for role, hours in (("admin", 2), ("user", 5)):
                with self.subTest(role=role):
                    deadline = now - timedelta(hours=hours)
                    db.fetchone.return_value = dict(role=role, started=deadline + timedelta(minutes=1))
                    user = asyncio.run(auth.get_current_user(creds, db))
                    self.assertEqual(user["role"], role)
                    db.fetchone.return_value = dict(role=role, started=deadline)
                    with self.assertRaises(HTTPException) as error:
                        asyncio.run(auth.get_current_user(creds, db))
                    self.assertEqual(error.exception.status_code, 401)
            db.fetchone.return_value = None
            with self.assertRaises(HTTPException) as error:
                asyncio.run(auth.get_current_user(creds, db))
            self.assertEqual(error.exception.status_code, 401)
