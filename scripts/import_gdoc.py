#!/usr/bin/env python3
"""Google Doc -> threadsgate Maker Importer (v1.4.0).

Strict Maker-Checker invariants:
  - Parses Markdown or exported Google Docs (`gdrive readonly export <ID> --format md`)
  - Scrubs 100% of EXIF / XMP / IPTC / ICC / C2PA metadata via `scripts/strip_exif.py`
  - Runs local P0/P1 deterministic lint + policy schedule checks BEFORE network I/O
  - In `--push` mode, uploads clean media via `PUT /api/agent/media` and submits
    strictly `DRAFT` batches via `POST /api/agent/batches` (never approves or publishes)
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import strip_exif  # noqa: E402

THREADS_MAX_CHARS = 500
THREADS_MAX_LINKS = 5
THREADS_MAX_MEDIA = 10
MAX_REVIEWER_NOTE = 2000
USER_AGENT = "threadsgate-gdoc-importer/1.4.0"

TOPIC_TAG_RE = re.compile(r"^[^.&]{1,50}$", re.UNICODE)
CANDIDATE_GROUP_RE = re.compile(r"^[\w.-]{1,64}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")

URL_BODY = r"[^\s<>\"'）)】」』\u3000-\u303F\u3400-\u9FFF\uFF00-\uFFEF]"
URL_RE = re.compile(
    rf"\bhttps?://{URL_BODY}+|\b(?:[a-z0-9-]+\.)+(?:com|hk|net|org|io|co|app|dev|ai|me|sg|uk|us)(?:/{URL_BODY}*)?",
    re.IGNORECASE,
)
TRAILING_URL_PUNCT_RE = re.compile(r"[.,;:!?。，、！？]+$")

PLACEHOLDER_RE = re.compile(
    r"\{\{[^}]*\}\}|\[(?:待|TODO|TBD|PENDING|INSERT|填入)[^\]]*\]|待主席填入",
    re.IGNORECASE,
)
MARKDOWN_ARTIFACT_RE = re.compile(
    r"\*\*[^*\n]+\*\*|(?:^|\n)#{1,6} |\\[$>*_#\[\]()`~-]|(?:^|\n)>\s|\[[^\]\n]+\]\(https?://[^)]+\)"
)

POST_SPLIT_RE = re.compile(r"^##\s+(?:\*\*)?\s*Post\b(.*)$", re.IGNORECASE | re.MULTILINE)
SEGMENT_HEADER_RE = re.compile(
    r"^###\s*(?:\*\*)?\s*(1F|2F|3F|4F|5F|Primary|Reply(?:\s+\d+)?)\b.*$",
    re.IGNORECASE,
)
REF_IMAGE_DEF_RE = re.compile(
    r"^\[([^\]]+)\]:\s*<?data:image/(png|jpe?g);base64,([A-Za-z0-9+/=\s]+)>?\s*$",
    re.IGNORECASE,
)
INLINE_IMAGE_RE = re.compile(
    r"!\[([^\]]*)\](?:\(([^)]+)\)|\[([^\]]+)\])"
)
META_BULLET_PREFIX_RE = re.compile(r"^\s*(?:[-*+]\s+)?(.*)$")
META_BOLD_KEY_RE = re.compile(r"^\*\*([^*:：\n]+?)\s*(?:[:：]\s*\*\*|\*\*\s*[:：])\s*(.*)$")
META_WHOLE_BOLD_RE = re.compile(r"^\*\*([^*:：\n]+?)\s*[:：]\s*(.+?)\*\*\s*$")
META_PLAIN_RE = re.compile(r"^([A-Za-z0-9 _/-]+?)\s*[:：]\s*(.*)$")
GDOC_ID_RE = re.compile(r"(?:docs\.google\.com/document/d/|gdrive://)([a-zA-Z0-9_-]{10,})")
BARE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{15,}$")
GDRIVE_FILE_RE = re.compile(
    r"(?:drive\.google\.com/(?:file/d/|open\?id=|uc\?(?:[^#\s]*&)?id=)|gdrive://)([a-zA-Z0-9_-]{10,})"
)
DATA_URI_RE = re.compile(
    r"^<?data:image/(png|jpe?g);base64,([A-Za-z0-9+/=\s]+)>?$",
    re.IGNORECASE,
)


def is_extended_pictographic(ch: str) -> bool:
    cp = ord(ch)
    if (
        0x1F000 <= cp <= 0x1FAFF
        or 0x2600 <= cp <= 0x27BF
        or 0x2300 <= cp <= 0x23FF
        or 0x2B00 <= cp <= 0x2BFF
        or 0x1F1E6 <= cp <= 0x1F1FF
    ):
        return True
    return cp in {0x00A9, 0x00AE, 0x203C, 0x2049, 0x2122, 0x2139, 0x3030, 0x303D, 0x3297, 0x3299}


def split_graphemes(text: str) -> list[str]:
    """Approximate ECMA Intl.Segmenter grapheme clusters cleanly for emoji/ZWJ/VS16 counting."""
    clusters: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        start = i
        cp = ord(text[i])
        i += 1
        while i < n:
            nxt = ord(text[i])
            if (
                nxt == 0x200D  # ZWJ joins next cluster
                or nxt == 0xFE0F
                or nxt == 0xFE0E
                or 0x1F3FB <= nxt <= 0x1F3FF
                or unicodedata.combining(text[i]) > 0
                or unicodedata.category(text[i]) in {"Mn", "Mc"}
            ):
                if nxt == 0x200D and i + 1 < n:
                    i += 2
                    continue
                i += 1
                continue
            if 0x1F1E6 <= cp <= 0x1F1FF and 0x1F1E6 <= nxt <= 0x1F1FF and (i - start) == 1:
                i += 1
                break
            break
        clusters.append(text[start:i])
    return clusters


def count_threads_chars(text: str) -> int:
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    total = 0
    for g in split_graphemes(normalized):
        if any(is_extended_pictographic(ch) for ch in g):
            total += len(g.encode("utf-8"))
        else:
            total += len(g)
    return total


def normalize_newlines(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def extract_urls(text: str) -> list[str]:
    out: list[str] = []
    for m in URL_RE.finditer(text):
        cleaned = TRAILING_URL_PUNCT_RE.sub("", m.group(0))
        if cleaned:
            out.append(cleaned)
    return out


def host_of(url_or_domain: str) -> str | None:
    try:
        raw = url_or_domain if re.match(r"^https?://", url_or_domain, re.IGNORECASE) else f"https://{url_or_domain}"
        parsed = urllib.parse.urlparse(raw)
        host = (parsed.hostname or "").lower()
        return host[4:] if host.startswith("www.") else (host or None)
    except Exception:
        return None


def domain_matches(host: str, pattern: str) -> bool:
    p = pattern.lower().removeprefix("www.")
    return host == p or host.endswith("." + p)


def unwrap_google_redirect(url: str) -> str:
    try:
        parsed = urllib.parse.urlparse(url)
        host = (parsed.hostname or "").lower()
        if host in {"www.google.com", "google.com"} and parsed.path == "/url":
            qs = urllib.parse.parse_qs(parsed.query)
            target = qs.get("q", qs.get("url", []))[0] if (qs.get("q") or qs.get("url")) else ""
            if target and re.match(r"^https?://", target, re.IGNORECASE):
                return target
    except Exception:
        pass
    return url


def unescape_gdoc_markdown(text: str) -> str:
    """Unescape Google Docs Markdown backslash-escaped punctuation (including `:` and `&` in URLs)."""
    return re.sub(r"""\\([!"#$%&'()*+,./:;<=>?@\[\\\]^_`{|}~-])""", r"\1", text)


def denoise_prose(text: str) -> str:
    """Clean Google Docs Markdown export noise while preserving intentional paragraphs & author text."""
    text = normalize_newlines(text)
    text = unescape_gdoc_markdown(text)

    def _replace_md_link(m: re.Match[str]) -> str:
        label = m.group(1).strip()
        raw_url = unwrap_google_redirect(m.group(2).strip())
        norm_label = re.sub(r"^https?://", "", label, flags=re.IGNORECASE).rstrip("/").lower()
        norm_url = re.sub(r"^https?://", "", raw_url, flags=re.IGNORECASE).rstrip("/").lower()
        if not label or norm_label == norm_url:
            return raw_url
        return f"{label} {raw_url}"

    text = re.sub(r"\[([^\]\n]+)\]\((https?://[^)\s]+)\)", _replace_md_link, text)
    text = re.sub(r"<(https?://[^>\s]+)>", lambda m: unwrap_google_redirect(m.group(1)), text)
    text = re.sub(
        r"https?://(?:www\.)?google\.com/url\?[^\s<>\"')\]]+",
        lambda m: unwrap_google_redirect(m.group(0)),
        text,
    )

    lines = [re.sub(r"[ \t]+$", "", line) for line in text.split("\n")]
    cleaned = "\n".join(lines).strip()
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned


def clean_meta_value(val: str) -> str:
    val = val.strip()
    if val.startswith("**") and val.endswith("**") and len(val) >= 4:
        val = val[2:-2].strip()
    elif val.endswith("**") and val.count("**") % 2 == 1:
        val = val[:-2].strip()
    elif val.startswith("**") and val.count("**") % 2 == 1:
        val = val[2:].strip()
    if val.startswith("<") and val.endswith(">"):
        val = val[1:-1].strip()
    m = re.match(r"^\[([^\]]+)\]\((https?://[^)\s]+)\)$", val)
    if m:
        val = m.group(2)
    return unwrap_google_redirect(unescape_gdoc_markdown(val)).strip()


def parse_meta_line(line: str) -> tuple[str, str] | None:
    """Parse `- **Key:** val`, `- **Key**: val`, `- **Key: val**`, or `Key: val`."""
    m_b = META_BULLET_PREFIX_RE.match(line)
    body = (m_b.group(1) if m_b else line).strip()
    if not body:
        return None
    for pat in (META_BOLD_KEY_RE, META_WHOLE_BOLD_RE, META_PLAIN_RE):
        m = pat.match(body)
        if m:
            raw_key = m.group(1).strip().lower().replace("_", " ")
            raw_val = clean_meta_value(m.group(2))
            return raw_key, raw_val
    return None


def extract_gdoc_id(spec: str) -> str:
    s = spec.strip()
    m = GDOC_ID_RE.search(s)
    if m:
        return m.group(1)
    if BARE_ID_RE.match(s):
        return s
    raise ValueError(f"Could not extract Google Doc ID from `{spec}`")


def extract_gdrive_file_id(spec: str) -> str | None:
    m = GDRIVE_FILE_RE.search(spec.strip())
    return m.group(1) if m else None


def export_gdoc_markdown(doc_spec: str, out_md: Path) -> Path:
    doc_id = extract_gdoc_id(doc_spec)
    out_md.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        ["gdrive", "readonly", "export", doc_id, str(out_md), "--format", "md"],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0 or not out_md.is_file():
        raise RuntimeError(
            f"gdrive export failed for `{doc_id}` (rc={proc.returncode}): {proc.stderr.strip() or proc.stdout.strip()}"
        )
    return out_md


def _merge_banned_terms(root_obj: dict[str, Any], threads_obj: dict[str, Any]) -> list[str]:
    top_terms = root_obj.get("banned_terms") if root_obj is not threads_obj else []
    own_terms = threads_obj.get("banned_terms") or []
    merged: list[str] = []
    seen: set[str] = set()
    for raw in [*(top_terms or []), *(own_terms or [])]:
        term = str(raw).strip()
        if term and term not in seen:
            seen.add(term)
            merged.append(term)
    return merged


def load_policy(policy_path: Path) -> dict[str, Any]:
    raw_text = policy_path.read_text(encoding="utf-8")
    root_obj: dict[str, Any] | None = None
    obj: dict[str, Any] | None = None
    if policy_path.suffix.lower() == ".json":
        parsed = json.loads(raw_text)
        if isinstance(parsed, dict):
            root_obj = parsed
            obj = parsed["threads"] if isinstance(parsed.get("threads"), dict) else parsed
    else:
        blocks = re.findall(r"```json\s*([\s\S]*?)\s*```", raw_text)
        for blk in blocks:
            try:
                parsed = json.loads(blk)
            except json.JSONDecodeError:
                continue
            if isinstance(parsed, dict):
                if isinstance(parsed.get("threads"), dict):
                    root_obj = parsed
                    obj = parsed["threads"]
                    break
                if "brand_id" in parsed and "slots" in parsed:
                    root_obj = parsed
                    obj = parsed
                    break
        if obj is None:
            raise ValueError(f"No threads policy JSON block found in `{policy_path}`")

    if not isinstance(obj, dict) or root_obj is None:
        raise ValueError("Policy must be a JSON object")

    required_strs = ("brand_id", "display_name", "timezone")
    for k in required_strs:
        if not isinstance(obj.get(k), str) or not obj[k].strip():
            raise ValueError(f"Policy missing required string field `{k}`")

    slots = [str(s).strip() for s in (obj.get("slots") or []) if TIME_RE.match(str(s).strip())]
    if not slots:
        raise ValueError("Policy `slots` must contain at least one HH:MM slot")

    return {
        "brand_id": str(obj["brand_id"]).strip(),
        "display_name": str(obj["display_name"]).strip(),
        "timezone": str(obj["timezone"]).strip(),
        "slots": slots,
        "max_posts_per_day": max(1, int(obj.get("max_posts_per_day", 3))),
        "primary_post_max_links": max(0, int(obj.get("primary_post_max_links", 0))),
        "reply_link_allowed_domains": [str(x).lower() for x in (obj.get("reply_link_allowed_domains") or [])],
        "forbidden_link_domains": [str(x).lower() for x in (obj.get("forbidden_link_domains") or [])],
        "banned_terms": _merge_banned_terms(root_obj, obj),
        "require_ai_label": bool(obj.get("require_ai_label", False)),
    }


def _detect_img_ext(raw_bytes: bytes, hint: str = "") -> str:
    if raw_bytes.startswith(strip_exif.PNG_SIGNATURE):
        return ".png"
    if raw_bytes.startswith(b"\xff\xd8"):
        return ".jpg"
    lower = hint.lower()
    if lower in {".png", "png"}:
        return ".png"
    if lower in {".jpg", ".jpeg", "jpg", "jpeg"}:
        return ".jpg"
    raise ValueError(f"Unsupported or corrupt image data (expected PNG or JPEG, hint={hint!r})")


def resolve_and_scrub_media(
    spec: str,
    alt_text: str | None,
    *,
    ref_images: dict[str, tuple[str, bytes]],
    media_dir: Path | None,
    doc_dir: Path | None,
    work_dir: Path,
    screencap: bool,
    max_width: int,
    media_registry: dict[str, Path],
) -> dict[str, Any]:
    raw_dir = work_dir / "raw"
    clean_dir = work_dir / "clean"
    raw_dir.mkdir(parents=True, exist_ok=True)
    clean_dir.mkdir(parents=True, exist_ok=True)

    spec_clean = clean_meta_value(spec)
    m_img = INLINE_IMAGE_RE.match(spec_clean)
    if m_img:
        if not (alt_text and alt_text.strip()) and (m_img.group(1) or "").strip():
            alt_text = m_img.group(1).strip()
        spec_clean = clean_meta_value(m_img.group(2) or f"[{m_img.group(3)}]")

    src_path: Path | None = None
    ext: str = ""

    # 1. Google Docs reference key `[image1]` or `image1`
    ref_key = spec_clean.strip("[]")
    if ref_key in ref_images:
        ext, raw_bytes = ref_images[ref_key]
        src_path = raw_dir / f"ref_{re.sub(r'[^A-Za-z0-9_-]', '_', ref_key)}{ext}"
        src_path.write_bytes(raw_bytes)
    else:
        # 2. Inline data:image/(png|jpeg);base64,...
        m_data = DATA_URI_RE.match(spec_clean)
        if m_data:
            fmt = m_data.group(1).lower()
            raw_bytes = base64.b64decode(re.sub(r"\s+", "", m_data.group(2)))
            ext = _detect_img_ext(raw_bytes, fmt)
            digest = hashlib.sha256(raw_bytes).hexdigest()[:16]
            src_path = raw_dir / f"inline_{digest}{ext}"
            src_path.write_bytes(raw_bytes)
        else:
            # 3. Google Drive link or ID
            drive_id = extract_gdrive_file_id(spec_clean)
            if drive_id:
                dl_tmp = raw_dir / f"gdrive_{drive_id}.bin"
                if not dl_tmp.is_file():
                    proc = subprocess.run(
                        ["gdrive", "readonly", "download", drive_id, "--out", str(dl_tmp)],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    if proc.returncode != 0 or not dl_tmp.is_file():
                        raise RuntimeError(
                            f"gdrive download failed for `{drive_id}`: {proc.stderr.strip() or proc.stdout.strip()}"
                        )
                raw_bytes = dl_tmp.read_bytes()
                ext = _detect_img_ext(raw_bytes)
                src_path = raw_dir / f"gdrive_{drive_id}{ext}"
                src_path.write_bytes(raw_bytes)
            else:
                # 4. Local file confined strictly to --media-dir or source doc_dir (no path traversal)
                candidate: Path | None = None
                raw_path = Path(spec_clean)
                if raw_path.is_absolute():
                    if media_dir is None:
                        raise ValueError(f"Absolute local image path `{spec_clean}` rejected without explicit --media-dir")
                    resolved = raw_path.resolve()
                    if not resolved.is_relative_to(media_dir.resolve()):
                        raise ValueError(f"Local image path `{spec_clean}` escapes media directory `{media_dir}`")
                    if resolved.is_file():
                        candidate = resolved
                else:
                    if ".." in raw_path.parts:
                        raise ValueError(f"Relative parent traversal (`..`) rejected in image path `{spec_clean}`")
                    for base in [b for b in (media_dir, doc_dir) if b is not None]:
                        base_resolved = base.resolve()
                        resolved = (base_resolved / raw_path).resolve()
                        if resolved.is_relative_to(base_resolved) and resolved.is_file():
                            candidate = resolved
                            break
                if candidate is None:
                    raise FileNotFoundError(f"Image source not found: `{spec_clean}`")
                raw_bytes = candidate.read_bytes()
                ext = _detect_img_ext(raw_bytes, candidate.suffix)
                src_path = candidate

    assert src_path is not None
    tmp_out = clean_dir / f"tmp_{hashlib.sha256(src_path.read_bytes()).hexdigest()[:16]}{ext}"
    strip_exif.sanitize_file(src_path, tmp_out, screencap=screencap, max_width=max_width)
    clean_bytes = tmp_out.read_bytes()
    markers = strip_exif.inspect_metadata_markers(clean_bytes, ext)
    if markers:
        raise RuntimeError(f"Metadata residue remained after sanitize_file: {markers}")

    sha = hashlib.sha256(clean_bytes).hexdigest()
    final_ext = "jpg" if ext in {".jpg", ".jpeg"} else "png"
    final_path = clean_dir / f"{sha}.{final_ext}"
    if tmp_out != final_path:
        final_path.write_bytes(clean_bytes)
        tmp_out.unlink(missing_ok=True)
    media_registry[f"{sha}.{final_ext}"] = final_path

    ref: dict[str, Any] = {"sha256": sha, "ext": final_ext}
    if alt_text and alt_text.strip():
        ref["alt_text"] = alt_text.strip()
    return ref


def parse_bool_flag(raw: str) -> bool:
    return raw.strip().lower() in {"1", "true", "yes", "y", "ai", "required", "on"}


def parse_gdoc_markdown(
    md_text: str,
    *,
    policy: dict[str, Any],
    batch_id_override: str | None = None,
    media_dir: Path | None = None,
    doc_dir: Path | None = None,
    work_dir: Path,
    screencap: bool = False,
    max_width: int = 1080,
) -> tuple[dict[str, Any], dict[str, Path]]:
    normalized = normalize_newlines(md_text)

    # Extract bottom reference-style Google Docs base64 images & strip them from text
    ref_images: dict[str, tuple[str, bytes]] = {}
    body_lines: list[str] = []
    for line in normalized.split("\n"):
        m_ref = REF_IMAGE_DEF_RE.match(line.strip())
        if m_ref:
            key = m_ref.group(1).strip()
            fmt = m_ref.group(2).lower()
            raw_bytes = base64.b64decode(re.sub(r"\s+", "", m_ref.group(3)))
            ext = _detect_img_ext(raw_bytes, fmt)
            ref_images[key] = (ext, raw_bytes)
        else:
            body_lines.append(line)
    cleaned_doc = "\n".join(body_lines)

    matches = list(POST_SPLIT_RE.finditer(cleaned_doc))
    if not matches:
        raise ValueError("No `## Post ...` sections found in input document.")

    preamble = cleaned_doc[: matches[0].start()]
    batch_id = batch_id_override
    declared_brand: str | None = None
    for line in preamble.split("\n"):
        parsed_meta = parse_meta_line(line)
        if not parsed_meta:
            continue
        key, val = parsed_meta
        if key in {"batch id", "batch"} and not batch_id and val:
            batch_id = val
        elif key in {"brand", "brand id"} and val:
            declared_brand = val.lower()

    if declared_brand and declared_brand != policy["brand_id"].lower():
        raise ValueError(
            f"Document Brand `{declared_brand}` does not match policy brand_id `{policy['brand_id']}`."
        )
    if not batch_id or not re.match(r"^[\w.-]{1,64}$", batch_id):
        raise ValueError(
            f"Missing or invalid `Batch ID` (`{batch_id}`). Provide `- **Batch ID:** YYYY-WNN` or `--batch-id`."
        )

    media_registry: dict[str, Path] = {}
    posts: list[dict[str, Any]] = []

    for idx, m in enumerate(matches):
        seg_start = m.end()
        seg_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(cleaned_doc)
        block = cleaned_doc[seg_start:seg_end]

        lines = block.split("\n")
        meta: dict[str, Any] = {
            "images": [],
            "alts": [],
            "reviewer_notes": [],
        }
        explicit_seg_idx = next(
            (li for li, ln in enumerate(lines) if SEGMENT_HEADER_RE.match(ln.strip())),
            None,
        )
        scan_limit = explicit_seg_idx if explicit_seg_idx is not None else len(lines)
        body_start_idx = scan_limit

        for li in range(scan_limit):
            line = lines[li]
            stripped = line.strip()
            if not stripped or stripped == "---":
                continue
            parsed_meta = parse_meta_line(line)
            if parsed_meta:
                key, val = parsed_meta
                if key in {"date", "local date"}:
                    meta["local_date"] = val
                elif key in {"slot", "time", "publish slot"}:
                    meta["slot"] = val
                elif key in {"client ref", "ref", "id"}:
                    meta["client_ref"] = val
                elif key in {"topic", "topic tag"}:
                    meta["topic_tag"] = val
                elif key in {"candidate group", "group"}:
                    meta["candidate_group"] = val
                elif key in {"ai label", "made with ai", "is made with ai"}:
                    meta["is_made_with_ai"] = parse_bool_flag(val)
                elif key in {"reviewer note", "note", "notes"}:
                    if val:
                        meta["reviewer_notes"].append(val)
                elif key in {"image", "images", "media", "photo"}:
                    if val and val.lower() not in {"none", "n/a", "-"}:
                        if "data:image/" in val.lower() or val.lstrip().startswith("!["):
                            meta["images"].append(val)
                        else:
                            for part in [p.strip() for p in val.split(",") if p.strip()]:
                                meta["images"].append(part)
                elif key in {"alt", "alt text", "image alt"}:
                    if val:
                        meta["alts"].append(val)
                else:
                    if explicit_seg_idx is not None:
                        raise ValueError(
                            f"Post {idx + 1}: unrecognized metadata key `{key}` before `###` segment header."
                        )
                    body_start_idx = li
                    break
            else:
                if explicit_seg_idx is not None:
                    raise ValueError(
                        f"Post {idx + 1}: unexpected non-metadata line before `###` segment header: `{stripped}`"
                    )
                body_start_idx = li
                break

        content_lines = lines[body_start_idx:]
        seg_buckets: list[tuple[str, list[str]]] = []
        current_label: str | None = None
        current_lines: list[str] = []

        for line in content_lines:
            stripped = line.strip()
            if stripped == "---":
                continue
            m_seg = SEGMENT_HEADER_RE.match(stripped)
            if m_seg:
                if current_label is not None:
                    seg_buckets.append((current_label, current_lines))
                elif any(x.strip() for x in current_lines):
                    seg_buckets.append(("1F", current_lines))
                current_label = m_seg.group(1).upper()
                current_lines = []
            else:
                current_lines.append(line)
        if current_label is not None:
            seg_buckets.append((current_label, current_lines))
        elif any(x.strip() for x in current_lines):
            seg_buckets.append(("1F", current_lines))

        segments: list[dict[str, Any]] = []
        for s_idx, (_lbl, raw_seg_lines) in enumerate(seg_buckets):
            raw_seg_text = "\n".join(raw_seg_lines)
            seg_media_specs: list[tuple[str, str | None]] = []

            def _extract_inline_img(im: re.Match[str]) -> str:
                alt = (im.group(1) or "").strip() or None
                src = im.group(2) or f"[{im.group(3)}]"
                seg_media_specs.append((src, alt))
                return ""

            stripped_seg = INLINE_IMAGE_RE.sub(_extract_inline_img, raw_seg_text)
            seg_text = denoise_prose(stripped_seg)

            # Attach post-level `Image:`/`Alt:` metadata to 1F (index 0) and apply fallback Alt to inline 1F images
            if s_idx == 0:
                alt_idx = 0
                for sm_i, (img_src, img_alt) in enumerate(seg_media_specs):
                    if not img_alt and alt_idx < len(meta["alts"]):
                        seg_media_specs[sm_i] = (img_src, meta["alts"][alt_idx])
                        alt_idx += 1
                for img_spec in meta["images"]:
                    alt = meta["alts"][alt_idx] if alt_idx < len(meta["alts"]) else (
                        meta["alts"][0] if len(meta["images"]) == 1 and len(meta["alts"]) == 1 else None
                    )
                    if alt_idx < len(meta["alts"]):
                        alt_idx += 1
                    seg_media_specs.append((img_spec, alt))

            seg_media: list[dict[str, Any]] = []
            for img_spec, alt_val in seg_media_specs:
                seg_media.append(
                    resolve_and_scrub_media(
                        img_spec,
                        alt_val,
                        ref_images=ref_images,
                        media_dir=media_dir,
                        doc_dir=doc_dir,
                        work_dir=work_dir,
                        screencap=screencap,
                        max_width=max_width,
                        media_registry=media_registry,
                    )
                )

            seg_obj: dict[str, Any] = {"text": seg_text}
            if seg_media:
                seg_obj["media"] = seg_media
            segments.append(seg_obj)

        local_date = str(meta.get("local_date") or "").strip()
        slot = str(meta.get("slot") or "").strip()
        client_ref = str(meta.get("client_ref") or f"post-{idx + 1:02d}-{local_date}-{slot.replace(':', '')}").strip()
        post_obj: dict[str, Any] = {
            "client_ref": client_ref,
            "local_date": local_date,
            "slot": slot,
            "segments": segments,
        }
        if meta.get("topic_tag"):
            post_obj["topic_tag"] = meta["topic_tag"]
        if meta.get("candidate_group"):
            post_obj["candidate_group"] = meta["candidate_group"]
        if meta["reviewer_notes"]:
            post_obj["reviewer_note"] = "\n".join(meta["reviewer_notes"]).strip()
        if "is_made_with_ai" in meta:
            post_obj["is_made_with_ai"] = bool(meta["is_made_with_ai"])
        posts.append(post_obj)

    payload = {
        "batch_id": batch_id,
        "policy": policy,
        "posts": posts,
    }
    return payload, media_registry


def lint_segments(
    segments: list[dict[str, Any]],
    policy: dict[str, Any],
    *,
    is_made_with_ai: bool = False,
) -> list[dict[str, Any]]:
    """Deterministic lint matching `src/core/lint.ts` P0/P1 rules."""
    findings: list[dict[str, Any]] = []

    def add(severity: str, code: str, segment: int, message: str) -> None:
        findings.append({"severity": severity, "code": code, "segment": segment, "message": message})

    if not segments:
        add("P0", "EMPTY_POST", 0, "post has no segments")
        return findings

    if policy.get("require_ai_label") and not is_made_with_ai:
        add("P0", "AI_LABEL_REQUIRED", 0, "policy requires is_made_with_ai=true on every post")

    for i, seg in enumerate(segments):
        text = normalize_newlines(str(seg.get("text") or ""))
        media = list(seg.get("media") or [])
        chars = count_threads_chars(text)
        links = extract_urls(text)

        if len(text.strip()) == 0 and len(media) == 0:
            add("P0", "EMPTY_SEGMENT", i, f"segment {i + 1} has neither text nor media")
        if chars > THREADS_MAX_CHARS:
            add("P0", "OVER_CHAR_LIMIT", i, f"segment {i + 1} is {chars} chars (Threads max {THREADS_MAX_CHARS})")
        if len(links) > THREADS_MAX_LINKS:
            add("P0", "OVER_LINK_LIMIT", i, f"segment {i + 1} has {len(links)} links (Threads max {THREADS_MAX_LINKS})")
        if len(media) > THREADS_MAX_MEDIA:
            add("P0", "OVER_MEDIA_LIMIT", i, f"segment {i + 1} attaches {len(media)} media items (max {THREADS_MAX_MEDIA})")

        m_ph = PLACEHOLDER_RE.search(text)
        if m_ph:
            add("P0", "UNFILLED_PLACEHOLDER", i, f'unfilled placeholder "{m_ph.group(0)}"')

        lower = text.lower()
        for raw_term in policy.get("banned_terms") or []:
            term = str(raw_term).strip()
            if term and term.lower() in lower:
                add("P0", "BANNED_TERM", i, f'contains banned term "{term}"')

        if i == 0 and len(links) > int(policy.get("primary_post_max_links", 0)):
            add(
                "P0",
                "PRIMARY_LINK_POLICY",
                i,
                f"1F has {len(links)} link(s); policy allows at most {policy['primary_post_max_links']}",
            )

        for link in links:
            host = host_of(link)
            if not host:
                add("P0", "FORBIDDEN_DOMAIN", i, f'malformed or unparseable link host "{link}"')
                continue
            forb = next((d for d in (policy.get("forbidden_link_domains") or []) if domain_matches(host, d)), None)
            if forb:
                add("P0", "FORBIDDEN_DOMAIN", i, f'forbidden domain "{host}" (matched {forb})')
                continue
            allowed = policy.get("reply_link_allowed_domains") or []
            if i > 0 and allowed and not any(domain_matches(host, d) for d in allowed):
                add(
                    "P0",
                    "REPLY_DOMAIN_NOT_ALLOWED",
                    i,
                    f'reply link "{host}" not in allowed domains ({", ".join(allowed)})',
                )

        if MARKDOWN_ARTIFACT_RE.search(text):
            add("P1", "MARKDOWN_ARTIFACT", i, "raw markdown syntax renders literally on Threads")
        if re.search(r"[ \t]+\n", text):
            add("P1", "TRAILING_WHITESPACE", i, "trailing spaces on one or more lines")
        if "\n\n\n" in text:
            add("P1", "EXCESS_BLANK_LINES", i, "3+ consecutive newlines will collapse unevenly")
        if text != text.strip():
            add("P1", "EDGE_WHITESPACE", i, "leading or trailing blank lines/spaces around segment")

        longest_para = max((count_threads_chars(p) for p in text.split("\n\n")), default=0)
        if chars > 200 and longest_para > 220:
            add("P1", "WALL_OF_TEXT", i, "paragraph >220 chars; split for 390px mobile scanability")

        if any(not str(m.get("alt_text") or "").strip() for m in media):
            add("P1", "MISSING_ALT_TEXT", i, "image missing alt_text accessibility description")

    return findings


def validate_batch(payload: dict[str, Any]) -> tuple[list[dict[str, Any]], int, int]:
    """Validate structural fields, policy schedule/daily caps, and run P0/P1 segment linter."""
    policy = payload["policy"]
    posts = payload["posts"]
    per_day_counts: dict[str, int] = {}
    report: list[dict[str, Any]] = []
    total_p0 = 0
    total_p1 = 0

    for idx, p in enumerate(posts):
        post_findings: list[dict[str, Any]] = []
        date_val = str(p.get("local_date") or "")
        slot_val = str(p.get("slot") or "")

        if not DATE_RE.match(date_val):
            post_findings.append({"severity": "P0", "code": "BAD_DATE", "segment": 0, "message": f"invalid Date `{date_val}` (expected YYYY-MM-DD)"})
        else:
            per_day_counts[date_val] = per_day_counts.get(date_val, 0) + 1
            if per_day_counts[date_val] > int(policy["max_posts_per_day"]):
                post_findings.append({
                    "severity": "P0",
                    "code": "DAILY_CAP_EXCEEDED",
                    "segment": 0,
                    "message": f"{per_day_counts[date_val]} posts on {date_val} exceed max_posts_per_day={policy['max_posts_per_day']}",
                })

        if not TIME_RE.match(slot_val):
            post_findings.append({"severity": "P0", "code": "BAD_SLOT", "segment": 0, "message": f"invalid Slot `{slot_val}` (expected HH:MM)"})
        elif slot_val not in policy["slots"]:
            post_findings.append({
                "severity": "P0",
                "code": "SLOT_NOT_ALLOWED",
                "segment": 0,
                "message": f"slot `{slot_val}` not in policy.slots ({', '.join(policy['slots'])})",
            })

        if p.get("topic_tag") and not TOPIC_TAG_RE.match(p["topic_tag"]):
            post_findings.append({"severity": "P0", "code": "BAD_TOPIC_TAG", "segment": 0, "message": "topic_tag: 1–50 chars, no '.' or '&'"})
        if p.get("candidate_group") and not CANDIDATE_GROUP_RE.match(p["candidate_group"]):
            post_findings.append({"severity": "P0", "code": "BAD_CANDIDATE_GROUP", "segment": 0, "message": "candidate_group: 1–64 chars [A-Za-z0-9_.-]"})
        if p.get("reviewer_note") and len(p["reviewer_note"]) > MAX_REVIEWER_NOTE:
            post_findings.append({"severity": "P0", "code": "BAD_REVIEWER_NOTE", "segment": 0, "message": f"reviewer_note > {MAX_REVIEWER_NOTE} chars"})

        is_ai = bool(p.get("is_made_with_ai", policy.get("require_ai_label", False)))
        post_findings.extend(lint_segments(p["segments"], policy, is_made_with_ai=is_ai))

        p0 = sum(1 for f in post_findings if f["severity"] == "P0")
        p1 = sum(1 for f in post_findings if f["severity"] == "P1")
        total_p0 += p0
        total_p1 += p1
        report.append({
            "index": idx + 1,
            "client_ref": p["client_ref"],
            "local_date": date_val,
            "slot": slot_val,
            "p0": p0,
            "p1": p1,
            "findings": post_findings,
        })

    return report, total_p0, total_p1


def push_to_threadsgate(
    *,
    api_base: str,
    api_key: str,
    payload: dict[str, Any],
    media_registry: dict[str, Path],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    base = api_base.rstrip("/")
    media_results: list[dict[str, Any]] = []

    for filename, path in sorted(media_registry.items()):
        ext = path.suffix.lower()
        ctype = "image/jpeg" if ext in {".jpg", ".jpeg"} else "image/png"
        raw = path.read_bytes()
        req = urllib.request.Request(
            f"{base}/api/agent/media",
            data=raw,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": ctype,
                "User-Agent": USER_AGENT,
            },
            method="PUT",
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                resp_obj = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"Media PUT failed ({err.code}) for `{filename}`: {detail}") from err

        expected_sha = filename.split(".")[0]
        if resp_obj.get("sha256") != expected_sha:
            raise RuntimeError(f"Media sha256 mismatch: expected {expected_sha}, got {resp_obj.get('sha256')}")
        media_results.append(resp_obj)

    req_batch = urllib.request.Request(
        f"{base}/api/agent/batches",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req_batch, timeout=30) as resp:
            batch_resp = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Batch POST failed ({err.code}): {detail}") from err

    return media_results, batch_resp


def resolve_api_key(env_var_name: str) -> str:
    val = os.environ.get(env_var_name, "").strip()
    if not val and env_var_name == "THREADSGATE_AGENT_API_KEY":
        val = os.environ.get("THREADSGATE_AGENT_KEY", "").strip()
    return val


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Import a PR team Markdown / Google Doc into strictly DRAFT threadsgate batches."
    )
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--input", help="Local Markdown file path (UTF-8).")
    src.add_argument("--gdoc", help="Google Doc ID or URL (`docs.google.com/document/d/<ID>/edit`).")
    parser.add_argument("--policy", required=True, help="Path to brand policy JSON or AGENTS.md cartridge.")
    parser.add_argument("--batch-id", help="Override Batch ID from document header.")
    parser.add_argument("--media-dir", help="Base directory for relative local `Image:` paths.")
    parser.add_argument("--work-dir", help="Directory for scrubbed media artifacts (default: temporary directory).")
    parser.add_argument("--screencap", action="store_true", help="Apply 1080px screencap rebuild during EXIF stripping.")
    parser.add_argument("--max-width", type=int, default=1080, help="Target max width for --screencap (default: 1080).")
    parser.add_argument("--strict-p1", action="store_true", help="Treat P1 advisory findings as blocking (exit 2).")
    parser.add_argument("--dry-run", action="store_true", help="Parse, sanitize media, lint, and emit JSON without HTTP calls.")
    parser.add_argument("--out-json", help="Write compiled batch payload JSON to this path.")
    parser.add_argument("--push", action="store_true", help="Upload scrubbed media (`PUT /api/agent/media`) and submit DRAFT batch (`POST /api/agent/batches`).")
    parser.add_argument("--api-base", default=os.environ.get("THREADSGATE_URL", "http://localhost:8787"), help="threadsgate base URL.")
    parser.add_argument("--api-key-env", default="THREADSGATE_AGENT_API_KEY", help="Env var holding AGENT_API_KEY (default: THREADSGATE_AGENT_API_KEY, falls back to THREADSGATE_AGENT_KEY).")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.push and args.dry_run:
        parser.error("Specify either --push or --dry-run, not both.")

    policy = load_policy(Path(args.policy).resolve())

    with tempfile.TemporaryDirectory(prefix="threadsgate-gdoc-") as tmp_str:
        tmp_root = Path(tmp_str)
        work_dir = Path(args.work_dir).resolve() if args.work_dir else (tmp_root / "media")

        if args.gdoc:
            md_path = export_gdoc_markdown(args.gdoc, tmp_root / "exported.md")
            doc_dir = None
        else:
            md_path = Path(args.input).resolve()
            if not md_path.is_file():
                print(f"ERROR: input file not found: {md_path}", file=sys.stderr)
                return 1
            doc_dir = md_path.parent

        media_dir = Path(args.media_dir).resolve() if args.media_dir else doc_dir
        md_text = md_path.read_text(encoding="utf-8")

        try:
            payload, media_registry = parse_gdoc_markdown(
                md_text,
                policy=policy,
                batch_id_override=args.batch_id,
                media_dir=media_dir,
                doc_dir=doc_dir,
                work_dir=work_dir,
                screencap=args.screencap,
                max_width=args.max_width,
            )
        except Exception as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 1

        report, total_p0, total_p1 = validate_batch(payload)
        for row in report:
            print(
                f"Post {row['index']} [{row['client_ref']}] {row['local_date']} {row['slot']} -> P0={row['p0']} P1={row['p1']}",
                file=sys.stderr,
            )
            for f in row["findings"]:
                print(f"  - [{f['severity']}] {f['code']}: {f['message']}", file=sys.stderr)

        if args.out_json:
            out_path = Path(args.out_json)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

        blocked = total_p0 > 0 or (args.strict_p1 and total_p1 > 0)
        if blocked:
            print(
                f"BLOCKED: {total_p0} P0 and {total_p1} P1 finding(s) detected; refusing to submit batch.",
                file=sys.stderr,
            )
            return 2

        if args.push:
            api_key = resolve_api_key(args.api_key_env)
            if not api_key:
                hint = " or `THREADSGATE_AGENT_KEY`" if args.api_key_env == "THREADSGATE_AGENT_API_KEY" else ""
                print(f"ERROR: environment variable `{args.api_key_env}`{hint} is not set.", file=sys.stderr)
                return 1
            media_res, batch_res = push_to_threadsgate(
                api_base=args.api_base,
                api_key=api_key,
                payload=payload,
                media_registry=media_registry,
            )
            print(
                json.dumps(
                    {
                        "ok": True,
                        "mode": "push",
                        "batch_id": payload["batch_id"],
                        "posts": len(payload["posts"]),
                        "media_uploaded": len(media_res),
                        "response": batch_res,
                    },
                    indent=2,
                    ensure_ascii=False,
                )
            )
        else:
            print(
                json.dumps(
                    {
                        "ok": True,
                        "mode": "dry-run",
                        "batch_id": payload["batch_id"],
                        "brand_id": policy["brand_id"],
                        "posts": len(payload["posts"]),
                        "media_scrubbed": sorted(media_registry.keys()),
                        "p0": total_p0,
                        "p1": total_p1,
                    },
                    indent=2,
                    ensure_ascii=False,
                )
            )
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
