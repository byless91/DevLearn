import unittest
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app.main import app
from backend.app.security import Pairing

BASE = "http://127.0.0.1:8765"


class SecurityTest(unittest.TestCase):
    def test_pair_guards(self):
        with (
            TemporaryDirectory() as data,
            patch.dict("os.environ", DEVLEARN_DATA_DIR=data),
            TestClient(app, base_url=BASE) as client,
        ):
            code = app.state.auth.code
            self.assertEqual(client.get("/api/health").status_code, 403)
            for headers in (
                {},
                {"Origin": "https://example.com"},
                {"Host": "example.com", "Origin": BASE},
            ):
                self.assertEqual(
                    client.post(
                        "/api/pair", json={"code": code}, headers=headers
                    ).status_code,
                    403,
                )
            headers = {"Origin": BASE}
            self.assertEqual(
                client.post(
                    "/api/pair", json={"code": code}, headers=headers
                ).status_code,
                200,
            )
            self.assertEqual(client.get("/api/health").status_code, 200)
            self.assertEqual(
                client.post(
                    "/api/pair", json={"code": code}, headers=headers
                ).status_code,
                403,
            )
            self.assertEqual(
                client.post("/api/runs", json={}, headers=headers).status_code, 403
            )

    def test_limits(self):
        auth = Pairing()
        for _ in range(5):
            self.assertFalse(auth.redeem("wrong"))
        self.assertFalse(auth.redeem(auth.code))
        auth = Pairing()
        auth.deadline = 0
        self.assertFalse(auth.redeem(auth.code))
