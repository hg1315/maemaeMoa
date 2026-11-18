"""Import local captures into an already configured local Maemae Moa account."""

import argparse
from contextlib import ExitStack
from getpass import getpass
from pathlib import Path
from urllib.parse import urlparse

import httpx


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--url", default="http://127.0.0.1:8765")
    args = parser.parse_args()
    parsed = urlparse(args.url)
    if parsed.scheme != "http" or parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
        parser.error("This helper only sends files to the local HTTP app.")
    folder = args.folder.resolve(strict=True)
    if not folder.is_dir():
        parser.error("Expected a folder.")
    paths = sorted(p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"})
    if not paths:
        parser.error("No supported images found.")
    username = input("Username: ").strip()
    password = getpass("Password: ")
    with httpx.Client(base_url=args.url, timeout=120, trust_env=False) as client:
        login = client.post("/api/auth/login", json={"username": username, "password": password})
        del password
        if login.status_code != 200:
            raise SystemExit("Login failed. Create your account in the app first.")
        created = duplicates = 0
        try:
            # One original per request keeps memory bounded and gives clear failures.
            for path in paths:
                with ExitStack() as stack:
                    source = stack.enter_context(path.open("rb"))
                    result = client.post("/api/assets", files=[("files", (path.name, source))])
                if result.status_code != 200:
                    raise SystemExit(f"Import stopped at {path.name}: HTTP {result.status_code}. Earlier imports remain saved.")
                payload = result.json()
                created += len(payload["items"])
                duplicates += len(payload["duplicates"])
                print(f"Imported: {path.name}")
        finally:
            client.post("/api/auth/logout")
    print(f"New: {created}; existing: {duplicates}. Set record dates and instruments in the app.")


if __name__ == "__main__":
    main()
