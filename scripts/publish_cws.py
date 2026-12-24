#!/usr/bin/env python3
"""
Publish or update AI Chat Workbench via Chrome Web Store API v2 (2026 official endpoints).

Note: Google's Chrome Web Store API v2 requires creating the initial item ONCE in the
Developer Dashboard (`https://chrome.google.com/webstore/devconsole`) to obtain your
`PUBLISHER_ID` and 32-char `EXTENSION_ID`. All subsequent uploads, status checks, and
releases can be automated with this script.

Required environment variables:
  CWS_PUBLISHER_ID   UUID from Chrome Web Store Account Settings
  CWS_EXTENSION_ID   32-character extension ID assigned by Chrome Web Store
  CWS_ACCESS_TOKEN   Direct OAuth2 bearer token (scope: https://www.googleapis.com/auth/chromewebstore)
    -- OR provide refresh-token credentials instead of CWS_ACCESS_TOKEN --
  CWS_CLIENT_ID
  CWS_CLIENT_SECRET
  CWS_REFRESH_TOKEN

Examples:
  python3 scripts/publish_cws.py --status
  python3 scripts/publish_cws.py --zip dist/ai-chat-workbench-0.2.0.zip
  python3 scripts/publish_cws.py --zip dist/ai-chat-workbench-0.2.0.zip --publish
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API_HOST = "https://chromewebstore.googleapis.com"
TOKEN_URL = "https://oauth2.googleapis.com/token"


def get_access_token() -> str:
    direct = os.environ.get("CWS_ACCESS_TOKEN", "").strip()
    if direct:
        return direct
    client_id = os.environ.get("CWS_CLIENT_ID", "").strip()
    client_secret = os.environ.get("CWS_CLIENT_SECRET", "").strip()
    refresh_token = os.environ.get("CWS_REFRESH_TOKEN", "").strip()
    if not (client_id and client_secret and refresh_token):
        raise RuntimeError(
            "Missing Chrome Web Store OAuth credentials. Set CWS_ACCESS_TOKEN or "
            "(CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN)."
        )
    body = urllib.parse.urlencode(
        {
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        TOKEN_URL,
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    token = data.get("access_token")
    if not token:
        raise RuntimeError(f"OAuth token exchange returned no access_token: {data}")
    return token


def api_call(method: str, url: str, token: str, payload: bytes | None = None, content_type: str = "application/json") -> dict:
    headers = {"Authorization": f"Bearer {token}"}
    if payload is not None:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(url, data=payload, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Chrome Web Store API HTTP {err.code} on {url}:\n{detail}") from err


def main() -> int:
    parser = argparse.ArgumentParser(description="Chrome Web Store API v2 Publisher")
    parser.add_argument("--zip", dest="zip_path", help="Path to packaged extension ZIP")
    parser.add_argument("--publish", action="store_true", help="Submit uploaded revision for review/publishing")
    parser.add_argument("--staged", action="store_true", help="Use STAGED_PUBLISH instead of DEFAULT_PUBLISH")
    parser.add_argument("--status", action="store_true", help="Fetch current item status from CWS API v2")
    args = parser.parse_args()

    publisher_id = os.environ.get("CWS_PUBLISHER_ID", "").strip()
    extension_id = os.environ.get("CWS_EXTENSION_ID", "").strip()
    if not (publisher_id and extension_id):
        print(
            "Error: CWS_PUBLISHER_ID and CWS_EXTENSION_ID must be set.\n"
            "Note: Chrome Web Store API v2 requires uploading the initial ZIP once in\n"
            "https://chrome.google.com/webstore/devconsole to create the item and obtain its ID.\n"
            "See store/STORE_LISTING.md for ready-to-paste submission fields and screenshots.",
            file=sys.stderr,
        )
        return 2

    token = get_access_token()
    item_name = f"publishers/{publisher_id}/items/{extension_id}"

    if args.status:
        status_url = f"{API_HOST}/v2/{item_name}:fetchStatus"
        res = api_call("GET", status_url, token)
        print(json.dumps(res, indent=2, ensure_ascii=False))

    if args.zip_path:
        zp = Path(args.zip_path).resolve()
        if not zp.is_file():
            print(f"ZIP file not found: {zp}", file=sys.stderr)
            return 2
        upload_url = f"{API_HOST}/upload/v2/{item_name}:upload"
        res = api_call("POST", upload_url, token, payload=zp.read_bytes(), content_type="application/zip")
        print("Upload result:", json.dumps(res, indent=2, ensure_ascii=False))

    if args.publish:
        pub_url = f"{API_HOST}/v2/{item_name}:publish"
        body = json.dumps({"publishType": "STAGED_PUBLISH" if args.staged else "DEFAULT_PUBLISH"}).encode("utf-8")
        res = api_call("POST", pub_url, token, payload=body, content_type="application/json")
        print("Publish result:", json.dumps(res, indent=2, ensure_ascii=False))

    if not (args.status or args.zip_path or args.publish):
        parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
