#!/usr/bin/env python3
"""Unit tests for `scripts/import_gdoc.py` (v1.4.0 Google Doc -> threadsgate Maker Importer)."""
from __future__ import annotations

import base64
import hashlib
import http.server
import io
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
import unittest
from unittest import mock
import zlib

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import import_gdoc  # noqa: E402
import strip_exif  # noqa: E402

SAMPLE_POLICY = {
    "brand_id": "acme",
    "display_name": "Acme",
    "timezone": "Asia/Hong_Kong",
    "slots": ["08:30", "12:30", "19:30", "21:30"],
    "max_posts_per_day": 5,
    "primary_post_max_links": 0,
    "reply_link_allowed_domains": ["acme.example.com"],
    "forbidden_link_domains": ["pages.dev", "workers.dev"],
    "banned_terms": ["game-changer"],
    "require_ai_label": False,
}

TINY_CLEAN_JPEG_B64 = (
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/"
    "2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/"
    "wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/"
    "8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/"
    "9oADAMBAAIRAxEAPwDgaKKK+2PIP//Z"
)


def make_dirty_jpeg_bytes() -> bytes:
    """Create a valid 8x8 JPEG injected with EXIF (APP1) + C2PA (APP11) segments using zero external deps."""
    clean_jpg = base64.b64decode(TINY_CLEAN_JPEG_B64)
    assert clean_jpg.startswith(b"\xff\xd8")
    # Valid little-endian TIFF header inside Exif APP1 + C2PA APP11 chunk
    exif_payload = b"Exif\x00\x00II*\x00\x08\x00\x00\x00\x00\x00\x00\x00\x00\x00"
    app1 = b"\xff\xe1" + struct.pack(">H", len(exif_payload) + 2) + exif_payload
    c2pa_payload = b"urn:c2pa:fake-claim-bytes"
    app11 = b"\xff\xeb" + struct.pack(">H", len(c2pa_payload) + 2) + c2pa_payload
    return clean_jpg[:4] and (clean_jpg[:2] + app1 + app11 + clean_jpg[2:])


def make_png_bytes() -> bytes:
    """Create a valid 8x8 RGB PNG using only Python stdlib zlib/struct."""
    def chunk(ctype: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

    raw_rows = b"".join(b"\x00" + (b"\x16\xa3\x4a" * 8) for _ in range(8))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", 8, 8, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw_rows))
        + chunk(b"IEND", b"")
    )


class ImportGdocTests(unittest.TestCase):
    def test_01_template_parses_with_zero_findings(self) -> None:
        tpl_path = ROOT / "docs" / "templates" / "pr-batch-template.md"
        with tempfile.TemporaryDirectory() as tmp:
            payload, media_reg = import_gdoc.parse_gdoc_markdown(
                tpl_path.read_text(encoding="utf-8"),
                policy=SAMPLE_POLICY,
                doc_dir=tpl_path.parent,
                work_dir=Path(tmp),
            )
            report, p0, p1 = import_gdoc.validate_batch(payload)
            self.assertEqual(p0, 0, f"Unexpected P0s: {report}")
            self.assertEqual(p1, 0, f"Unexpected P1s: {report}")
            self.assertEqual(payload["batch_id"], "2027-W02")
            self.assertEqual(len(payload["posts"]), 2)
            self.assertEqual(len(media_reg), 1)
            p1_post = payload["posts"][0]
            self.assertEqual(p1_post["candidate_group"], "fx-audit-v1")
            self.assertIn("First-hour reply prompt", p1_post["reviewer_note"])
            self.assertEqual(len(p1_post["segments"][0]["media"]), 1)
            self.assertIn("4:5 comparison chart", p1_post["segments"][0]["media"][0]["alt_text"])

    def test_02_denoise_google_docs_escapes_and_redirects(self) -> None:
        raw = (
            "Check \\$400k transfers on weekend\\_rails\\.\n\n"
            "Open [https://acme.example.com/fx\\_audit](https://www.google.com/url?q=https://acme.example.com/fx_audit&sa=D&source=editors) "
            "or read [Settlement Guide](https://www.google.com/url?q=https://acme.example.com/guide&sa=D).\n\n"
            "Audit: [https\\://acme.example.com/fx-audit?utm\\_source=threads\\&utm\\_medium=social](https://acme.example.com/fx-audit?utm_source=threads&utm_medium=social)"
        )
        cleaned = import_gdoc.denoise_prose(raw)
        self.assertIn("$400k transfers on weekend_rails.", cleaned)
        self.assertNotIn("\\$", cleaned)
        self.assertNotIn("google.com/url", cleaned)
        self.assertNotIn("[Settlement Guide](", cleaned)
        self.assertIn("https://acme.example.com/fx_audit", cleaned)
        self.assertIn("Settlement Guide https://acme.example.com/guide", cleaned)
        expected_utm = "https://acme.example.com/fx-audit?utm_source=threads&utm_medium=social"
        self.assertEqual(cleaned.count(expected_utm), 1)

    def test_03_base64_reference_image_and_dirty_exif_scrubbing(self) -> None:
        dirty_jpg = make_dirty_jpeg_bytes()
        self.assertTrue(strip_exif.inspect_metadata_markers(dirty_jpg, ".jpg"))
        png_b64 = base64.b64encode(make_png_bytes()).decode("ascii")

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            dirty_path = tmp_dir / "dirty.jpg"
            dirty_path.write_bytes(dirty_jpg)

            md = (
                "Batch ID: 2027-W03\nBrand: acme\n\n"
                "## **Post 1 — Dirty JPEG + Inline Base64 Ref**\n"
                "- **Date：** 2027-02-01\n"
                "- **Slot：** 08:30\n"
                "- **Image:** dirty.jpg\n"
                "- **Alt:** Scrubbed local JPEG\n\n"
                "### **1F**\n\n"
                "Short update with pasted screenshot below:\n"
                "![Clean chart preview][image1]\n\n"
                "### 2F\n\n"
                "More details: https://acme.example.com/q1\n\n"
                f"[image1]: <data:image/png;base64,{png_b64}>\n"
            )
            payload, media_reg = import_gdoc.parse_gdoc_markdown(
                md,
                policy=SAMPLE_POLICY,
                media_dir=tmp_dir,
                work_dir=tmp_dir / "work",
            )
            report, p0, p1 = import_gdoc.validate_batch(payload)
            self.assertEqual((p0, p1), (0, 0), report)
            self.assertEqual(len(media_reg), 2)
            for fname, clean_path in media_reg.items():
                markers = strip_exif.inspect_metadata_markers(clean_path.read_bytes(), clean_path.suffix)
                self.assertEqual(markers, [], f"{fname} retained metadata markers: {markers}")

    def test_04_gdrive_doc_and_image_download_resolution(self) -> None:
        self.assertEqual(
            import_gdoc.extract_gdoc_id("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit?usp=sharing"),
            "1AbCdEfGhIjKlMnOpQrStUvWxYz",
        )
        self.assertEqual(
            import_gdoc.extract_gdrive_file_id("https://drive.google.com/file/d/1XyZ987654321AbCdEf/view"),
            "1XyZ987654321AbCdEf",
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            md_path = tmp_dir / "exported.md"
            md_path.write_text(
                "Batch ID: 2027-W04\nBrand: acme\n\n"
                "## Post 1 — Drive Image Test\n"
                "Date: 2027-02-03\nSlot: 19:30\n"
                "Image: https://drive.google.com/file/d/1XyZ987654321AbCdEf/view\n"
                "Alt: Drive chart\n\n"
                "### 1F\n\nClean copy synced from Drive.\n",
                encoding="utf-8",
            )

            def fake_run(cmd, **kwargs):
                if cmd[:3] == ["gdrive", "readonly", "download"]:
                    out_file = Path(cmd[cmd.index("--out") + 1])
                    out_file.write_bytes(make_dirty_jpeg_bytes())
                    return mock.Mock(returncode=0, stdout="", stderr="")
                raise AssertionError(f"Unexpected subprocess command: {cmd}")

            with mock.patch.object(import_gdoc.subprocess, "run", side_effect=fake_run):
                payload, media_reg = import_gdoc.parse_gdoc_markdown(
                    md_path.read_text(encoding="utf-8"),
                    policy=SAMPLE_POLICY,
                    work_dir=tmp_dir / "work",
                )
            report, p0, p1 = import_gdoc.validate_batch(payload)
            self.assertEqual((p0, p1), (0, 0), report)
            self.assertEqual(len(media_reg), 1)
            self.assertEqual(payload["posts"][0]["segments"][0]["media"][0]["ext"], "jpg")

    def test_05_domain_matches_never_strips_www_chars_erroneously(self) -> None:
        self.assertFalse(import_gdoc.domain_matches("ise.com", "wise.com"))
        self.assertTrue(import_gdoc.domain_matches("wise.com", "www.wise.com"))
        self.assertTrue(import_gdoc.domain_matches("sub.wise.com", "www.wise.com"))

    def test_06_p0_gates_block_and_exit_2(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            pol_path = tmp_dir / "policy.json"
            pol_path.write_text(json.dumps({"threads": SAMPLE_POLICY}), encoding="utf-8")
            bad_md = tmp_dir / "bad.md"
            bad_md.write_text(
                "Batch ID: 2027-W05\nBrand: acme\n\n"
                "## Post 1 — Violations\n"
                "Date: 2027-02-04\nSlot: 10:15\n\n"
                "### 1F\n\nCheck [TODO: fill figure] at https://acme.example.com/bad — a real game-changer.\n\n"
                "### 2F\n\nMirror: https://evil-unapproved.pages.dev/leak\n",
                encoding="utf-8",
            )
            rc = import_gdoc.main(["--input", str(bad_md), "--policy", str(pol_path), "--dry-run"])
            self.assertEqual(rc, 2)

    def test_07_strict_p1_blocks_wall_of_text_and_missing_alt(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            pol_path = tmp_dir / "policy.json"
            pol_path.write_text(json.dumps({"threads": SAMPLE_POLICY}), encoding="utf-8")
            png_path = tmp_dir / "shot.png"
            png_path.write_bytes(make_png_bytes())
            md_path = tmp_dir / "p1.md"
            md_path.write_text(
                "Batch ID: 2027-W06\nBrand: acme\n\n"
                "## Post 1 — P1 Advisory Test\n"
                "Date: 2027-02-05\nSlot: 08:30\nImage: shot.png\n\n"
                "### 1F\n\nShort post without alt text.\n",
                encoding="utf-8",
            )
            self.assertEqual(import_gdoc.main(["--input", str(md_path), "--policy", str(pol_path), "--dry-run"]), 0)
            self.assertEqual(
                import_gdoc.main(["--input", str(md_path), "--policy", str(pol_path), "--dry-run", "--strict-p1"]),
                2,
            )

    def test_08_emoji_utf8_byte_weight_and_daily_cap_gate(self) -> None:
        self.assertEqual(import_gdoc.count_threads_chars("A👉B"), 6)  # 1 + 4 + 1
        capped_policy = dict(SAMPLE_POLICY, max_posts_per_day=1)
        payload = {
            "batch_id": "2027-W07",
            "policy": capped_policy,
            "posts": [
                {"client_ref": "p1", "local_date": "2027-02-08", "slot": "08:30", "segments": [{"text": "First post."}]},
                {"client_ref": "p2", "local_date": "2027-02-08", "slot": "12:30", "segments": [{"text": "Second same day."}]},
            ],
        }
        report, p0, _ = import_gdoc.validate_batch(payload)
        self.assertGreaterEqual(p0, 1)
        codes = [f["code"] for r in report for f in r["findings"]]
        self.assertIn("DAILY_CAP_EXCEEDED", codes)

    def test_09_path_traversal_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            md = (
                "Batch ID: 2027-W08\nBrand: acme\n\n"
                "## Post 1 — Traversal Guard\n"
                "Date: 2027-02-09\nSlot: 08:30\nImage: ../../etc/passwd\n\n"
                "### 1F\n\nShould fail before disk read.\n"
            )
            with self.assertRaises(ValueError):
                import_gdoc.parse_gdoc_markdown(
                    md,
                    policy=SAMPLE_POLICY,
                    media_dir=tmp_dir,
                    work_dir=tmp_dir / "work",
                )

    def test_10_loads_policy_from_markdown_agents_cartridge(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            agents = Path(tmp) / "AGENTS.md"
            agents.write_text(
                "# Policy\n\n```json\n" + json.dumps({"schema_version": "1.0", "threads": SAMPLE_POLICY}) + "\n```\n",
                encoding="utf-8",
            )
            loaded = import_gdoc.load_policy(agents)
            self.assertEqual(loaded["brand_id"], "acme")
            self.assertEqual(loaded["slots"], ["08:30", "12:30", "19:30", "21:30"])

    def test_11_push_only_calls_agent_media_and_draft_batches(self) -> None:
        requests_seen: list[tuple[str, str, bytes]] = []

        class MockHandler(http.server.BaseHTTPRequestHandler):
            def do_PUT(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length)
                requests_seen.append(("PUT", self.path, body))
                sha = hashlib.sha256(body).hexdigest()
                self.send_response(201)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"sha256": sha, "ext": "png", "bytes": len(body)}).encode("utf-8"))

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length)
                requests_seen.append(("POST", self.path, body))
                self.send_response(201)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"policy": {"brand_id": "acme"}, "results": [{"status": "created"}]}).encode("utf-8"))

            def log_message(self, fmt, *args):
                return

        srv = http.server.HTTPServer(("127.0.0.1", 0), MockHandler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                tmp_dir = Path(tmp)
                pol_path = tmp_dir / "policy.json"
                pol_path.write_text(json.dumps(SAMPLE_POLICY), encoding="utf-8")
                tpl_path = ROOT / "docs" / "templates" / "pr-batch-template.md"
                with mock.patch.dict("os.environ", {"THREADSGATE_AGENT_API_KEY": "test-maker-key"}):
                    rc = import_gdoc.main([
                        "--input", str(tpl_path),
                        "--policy", str(pol_path),
                        "--push",
                        "--api-base", f"http://127.0.0.1:{srv.server_port}",
                    ])
            self.assertEqual(rc, 0)
            self.assertEqual([(m, p) for m, p, _ in requests_seen], [("PUT", "/api/agent/media"), ("POST", "/api/agent/batches")])
            # Confirm 0% EXIF on pushed bytes & zero approve/publish endpoints touched
            media_bytes = requests_seen[0][2]
            self.assertEqual(strip_exif.inspect_metadata_markers(media_bytes, ".png"), [])
            batch_body = json.loads(requests_seen[1][2].decode("utf-8"))
            self.assertEqual(batch_body["batch_id"], "2027-W02")
            self.assertEqual(len(batch_body["posts"]), 2)
        finally:
            srv.shutdown()
            srv.server_close()

    def test_12_whole_line_bold_meta_and_fail_closed_stray_pre_1f(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            png_path = tmp_dir / "chart.png"
            png_path.write_bytes(make_png_bytes())
            md = (
                "**Batch ID: 2027-W09**\nBrand: acme\n\n"
                "## Post 1 — Whole Line Bold Metadata\n"
                "- **Date:** 2027-02-10\n"
                "- **Slot:** 08:30\n"
                "- **Reviewer Note: Internal draft only — verify numbers with Ops**\n"
                "- **Image:** chart.png\n"
                "- **Alt:** Ops benchmark chart\n\n"
                "### 1F\n\nClean copy only.\n"
            )
            payload, media_reg = import_gdoc.parse_gdoc_markdown(
                md, policy=SAMPLE_POLICY, media_dir=tmp_dir, work_dir=tmp_dir / "work"
            )
            p = payload["posts"][0]
            self.assertEqual(p["reviewer_note"], "Internal draft only — verify numbers with Ops")
            self.assertEqual(len(p["segments"]), 1)
            self.assertEqual(p["segments"][0]["text"], "Clean copy only.")
            self.assertEqual(len(media_reg), 1)

            bad_md = (
                "Batch ID: 2027-W09\nBrand: acme\n\n"
                "## Post 1 — Stray Header Line\n"
                "- **Date:** 2027-02-10\n"
                "- **Slot:** 08:30\n"
                "- **Unknown Note Typo:** Should not silently leak into 1F\n\n"
                "### 1F\n\nActual 1F copy.\n"
            )
            with self.assertRaises(ValueError):
                import_gdoc.parse_gdoc_markdown(
                    bad_md, policy=SAMPLE_POLICY, media_dir=tmp_dir, work_dir=tmp_dir / "work"
                )

    def test_13_markdown_image_in_meta_and_alt_fallback_on_inline_1f_image(self) -> None:
        png_b64 = base64.b64encode(make_png_bytes()).decode("ascii")
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            md1 = (
                "Batch ID: 2027-W10\nBrand: acme\n\n"
                "## Post 1 — Pasted Onto Image Meta Line\n"
                "Date: 2027-02-11\nSlot: 08:30\n"
                "Image: ![][image1]\n"
                "Alt: Pasted directly on Image metadata line\n\n"
                "### 1F\n\nClean first floor.\n\n"
                f"[image1]: <data:image/png;base64,{png_b64}>\n"
            )
            p1, reg1 = import_gdoc.parse_gdoc_markdown(
                md1, policy=SAMPLE_POLICY, work_dir=tmp_dir / "w1"
            )
            self.assertEqual(len(reg1), 1)
            self.assertEqual(p1["posts"][0]["segments"][0]["media"][0]["alt_text"], "Pasted directly on Image metadata line")

            md2 = (
                "Batch ID: 2027-W11\nBrand: acme\n\n"
                "## Post 1 — Pasted Under 1F With Meta Alt\n"
                "Date: 2027-02-12\nSlot: 08:30\n"
                "Alt: Chart pasted inline under 1F\n\n"
                "### 1F\n\n![][image1]\n\nText under pasted chart.\n\n"
                f"[image1]: <data:image/png;base64,{png_b64}>\n"
            )
            p2, _ = import_gdoc.parse_gdoc_markdown(
                md2, policy=SAMPLE_POLICY, work_dir=tmp_dir / "w2"
            )
            report, p0, p1_cnt = import_gdoc.validate_batch(p2)
            self.assertEqual((p0, p1_cnt), (0, 0), report)
            self.assertEqual(p2["posts"][0]["segments"][0]["media"][0]["alt_text"], "Chart pasted inline under 1F")

    def test_14_load_policy_merges_top_level_and_threads_banned_terms(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            agents = Path(tmp) / "AGENTS.md"
            agents.write_text(
                "# Policy\n\n```json\n"
                + json.dumps({
                    "schema_version": "1.0",
                    "banned_terms": ["delve into", ""],
                    "threads": dict(SAMPLE_POLICY, banned_terms=["game-changer", "delve into"]),
                })
                + "\n```\n",
                encoding="utf-8",
            )
            pol = import_gdoc.load_policy(agents)
            self.assertEqual(pol["banned_terms"], ["delve into", "game-changer"])
            findings = import_gdoc.lint_segments([{"text": "Let us delve into settlement rails."}], pol)
            self.assertEqual([f["code"] for f in findings], ["BANNED_TERM"])

    def test_15_resolve_api_key_falls_back_to_threads_agent_key(self) -> None:
        with mock.patch.dict("os.environ", {"THREADSGATE_AGENT_API_KEY": "", "THREADSGATE_AGENT_KEY": "alt-key"}, clear=False):
            self.assertEqual(import_gdoc.resolve_api_key("THREADSGATE_AGENT_API_KEY"), "alt-key")
        with mock.patch.dict("os.environ", {"THREADSGATE_AGENT_API_KEY": "primary-key", "THREADSGATE_AGENT_KEY": "alt-key"}, clear=False):
            self.assertEqual(import_gdoc.resolve_api_key("THREADSGATE_AGENT_API_KEY"), "primary-key")
        with mock.patch.dict("os.environ", {"THREADSGATE_AGENT_KEY": "alt-key"}, clear=False):
            self.assertEqual(import_gdoc.resolve_api_key("CUSTOM_KEY"), "")


if __name__ == "__main__":
    unittest.main()
