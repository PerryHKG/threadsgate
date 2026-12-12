#!/usr/bin/env python3
"""
ThreadsRadar — Deterministic 7-Day Google News RSS Signal Harvester.

Fetches keyword-scoped Google News RSS feeds, parses RFC-2822 publication
timestamps, rejects any item older than `--days` (default 7), deduplicates
headlines, and prints clean JSON to stdout. Zero third-party dependencies.
"""
from __future__ import annotations

import argparse
import datetime as dt
import email.utils
import json
import re
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any


def normalize_title(title: str) -> str:
    # Strip trailing " - Publisher Name" suffix for deduplication
    base = re.sub(r"\s+-\s+[^-]+$", "", title.strip())
    return re.sub(r"[^a-z0-9]+", " ", base.lower()).strip()


def fetch_feed(query: str, days: int, hl: str, gl: str, timeout: int = 15) -> list[dict[str, Any]]:
    ceid = f"{gl}:{hl.split('-')[0]}"
    scoped_q = query if "when:" in query else f"{query} when:{days}d"
    params = urllib.parse.urlencode({"q": scoped_q, "hl": hl, "gl": gl, "ceid": ceid})
    url = f"https://news.google.com/rss/search?{params}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "ThreadsRadar-RSS/1.0 (+https://github.com/PerryHKG/threadsgate)",
            "Accept": "application/rss+xml, application/xml, text/xml",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        xml_bytes = resp.read()

    root = ET.fromstring(xml_bytes)
    now_utc = dt.datetime.now(dt.timezone.utc)
    cutoff = now_utc - dt.timedelta(days=days)
    items: list[dict[str, Any]] = []

    for item in root.findall("./channel/item"):
        raw_title = (item.findtext("title") or "").strip()
        pub_raw = (item.findtext("pubDate") or "").strip()
        link = (item.findtext("link") or "").strip()
        source_el = item.find("source")
        publisher = (source_el.text or "").strip() if source_el is not None else ""

        if not raw_title or not pub_raw:
            continue
        try:
            pub_dt = email.utils.parsedate_to_datetime(pub_raw)
            if pub_dt.tzinfo is None:
                pub_dt = pub_dt.replace(tzinfo=dt.timezone.utc)
            pub_utc = pub_dt.astimezone(dt.timezone.utc)
        except Exception:
            continue

        # Hard freshness gate: reject items older than `days` or >1h in the future
        if pub_utc < cutoff or pub_utc > now_utc + dt.timedelta(hours=1):
            continue

        clean_headline = re.sub(r"\s+-\s+[^-]+$", "", raw_title).strip() if publisher else raw_title
        age_hours = round((now_utc - pub_utc).total_seconds() / 3600.0, 1)
        items.append(
            {
                "title": clean_headline,
                "publisher": publisher or "Unknown",
                "pub_date_utc": pub_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "pub_date": pub_utc.strftime("%Y-%m-%d"),
                "age_hours": age_hours,
                "rss_link": link,
                "query": query,
            }
        )
    return items


def main() -> int:
    ap = argparse.ArgumentParser(description="Fetch fresh Google News RSS items within a strict day window.")
    ap.add_argument("--config", type=Path, help="Optional RADAR_CONFIG.json containing rss_queries, market_hl, market_gl, freshness_days.")
    ap.add_argument("--query", "-q", action="append", default=[], help="Search query (repeatable).")
    ap.add_argument("--days", type=int, default=None, help="Maximum article age in days (default: 7).")
    ap.add_argument("--hl", default=None, help="Locale code (default: en-US).")
    ap.add_argument("--gl", default=None, help="Country code (default: US).")
    ap.add_argument("--limit", type=int, default=30, help="Max deduplicated items to return (default: 30).")
    args = ap.parse_args()

    cfg: dict[str, Any] = {}
    if args.config:
        cfg = json.loads(args.config.read_text(encoding="utf-8"))

    queries: list[str] = list(args.query) or list(cfg.get("rss_queries", []))
    if not queries:
        sys.stderr.write("Error: provide at least one --query or --config with rss_queries.\n")
        return 2

    days = int(args.days if args.days is not None else cfg.get("freshness_days", 7))
    hl = str(args.hl or cfg.get("market_hl", "en-US"))
    gl = str(args.gl or cfg.get("market_gl", "US"))

    raw_items: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    for q in queries:
        try:
            raw_items.extend(fetch_feed(q, days=days, hl=hl, gl=gl))
        except Exception as exc:
            errors.append({"query": q, "error": str(exc)})

    # Sort newest first and deduplicate normalized headlines
    raw_items.sort(key=lambda x: x["pub_date_utc"], reverse=True)
    seen: set[str] = set()
    deduped: list[dict[str, Any]] = []
    for it in raw_items:
        key = normalize_title(it["title"])
        if not key or key in seen:
            continue
        seen.add(key)
        deduped.append(it)
        if len(deduped) >= args.limit:
            break

    out = {
        "fetched_at_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "freshness_days": days,
        "market": {"hl": hl, "gl": gl},
        "queries_run": len(queries),
        "count": len(deduped),
        "errors": errors,
        "items": deduped,
    }
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
