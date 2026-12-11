#!/usr/bin/env python3
"""Deterministic Asset Metadata Sanitizer (`strip_exif.py`).

Rebuilds clean `.jpg` / `.png` pixel buffers and strips 100% of EXIF, XMP, IPTC,
ICC, JUMBF, and C2PA provenance metadata chunks.

Supports:
1. Primary engine: Pillow (`PIL`) raw pixel buffer reconstruction (`Image.frombytes`).
2. Fallback engine: Zero-dependency pure-Python JPEG/PNG binary chunk sanitizer.
3. Verification mode (`--verify`): Binary marker audit returning non-zero if any
   metadata or C2PA chunk remains.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import struct
import sys
import zlib


FORBIDDEN_BINARY_SIGNATURES: tuple[tuple[str, bytes], ...] = (
    ("EXIF_HEADER", b"Exif\x00\x00"),
    ("XMP_NAMESPACE", b"http://ns.adobe.com/xap/1.0/"),
    ("XMP_EXT_NAMESPACE", b"http://ns.adobe.com/xmp/extension/"),
    ("IPTC_PHOTOSHOP", b"Photoshop 3.0"),
    ("C2PA_URN", b"urn:c2pa"),
    ("C2PA_JUMBF", b"c2pa.assertions"),
    ("C2PA_MANIFEST", b"c2pa.claim"),
)

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PNG_ALLOWED_CHUNKS = {
    b"IHDR",
    b"PLTE",
    b"tRNS",
    b"IDAT",
    b"IEND",
    b"pHYs",
    b"sRGB",
    b"gAMA",
    b"cHRM",
}


def inspect_metadata_markers(data: bytes, ext: str) -> list[str]:
    """Return list of detected metadata markers in raw image bytes."""
    detected: list[str] = []
    for label, sig in FORBIDDEN_BINARY_SIGNATURES:
        if sig in data:
            detected.append(label)

    lower_ext = ext.lower()
    if lower_ext in {".jpg", ".jpeg"} and data.startswith(b"\xff\xd8"):
        idx = 2
        length = len(data)
        while idx + 1 < length:
            if data[idx] != 0xFF:
                break
            while idx < length and data[idx] == 0xFF:
                idx += 1
            if idx >= length:
                break
            marker = data[idx]
            idx += 1
            if marker in (0xD8, 0xD9) or (0xD0 <= marker <= 0xD7) or marker == 0x01:
                continue
            if marker == 0xDA:  # Start of Scan (compressed pixel stream follows)
                break
            if idx + 2 > length:
                break
            seg_len = struct.unpack(">H", data[idx : idx + 2])[0]
            if seg_len < 2 or idx + seg_len > length:
                break
            # APP1..APP15 (0xE1..0xEF) and COM (0xFE) hold EXIF/XMP/IPTC/ICC/C2PA/comments
            if (0xE1 <= marker <= 0xEF) or marker == 0xFE:
                tag = f"JPEG_MARKER_0xFF{marker:02X}"
                if tag not in detected:
                    detected.append(tag)
            idx += seg_len

    elif lower_ext == ".png" and data.startswith(PNG_SIGNATURE):
        idx = 8
        length = len(data)
        while idx + 8 <= length:
            chunk_len = struct.unpack(">I", data[idx : idx + 4])[0]
            chunk_type = data[idx + 4 : idx + 8]
            chunk_end = idx + 12 + chunk_len
            if chunk_end > length:
                break
            if chunk_type not in PNG_ALLOWED_CHUNKS:
                detected.append(f"PNG_CHUNK_{chunk_type.decode('latin1', errors='replace')}")
            if chunk_type == b"IEND":
                break
            idx = chunk_end

    return detected


def strip_with_pillow(src: Path, dst: Path, *, screencap: bool = False, max_width: int = 1080) -> bool:
    """Attempt raw pixel-tuple reconstruction via Pillow. Return False if PIL unavailable."""
    try:
        from PIL import Image, ImageOps  # type: ignore
    except ImportError:
        return False

    with Image.open(src) as img:
        try:
            transposed = ImageOps.exif_transpose(img)
        except Exception:
            transposed = img.copy()

        if screencap:
            w, h = transposed.size
            if w >= 200 and h >= 200:
                dx = max(1, round(w * 0.008))
                dy = max(1, round(h * 0.008))
                transposed = transposed.crop((dx, dy, w - dx, h - dy))
            cw, ch = transposed.size
            target_w = min(max_width, cw) if cw > max_width else (cw - 2 if cw > 400 else cw)
            target_h = max(1, round(ch * (target_w / cw)))
            resample_fn = getattr(getattr(Image, "Resampling", Image), "LANCZOS")
            transposed = transposed.resize((target_w, target_h), resample=resample_fn)

        ext = dst.suffix.lower()
        if ext in {".jpg", ".jpeg"}:
            if transposed.mode in {"RGBA", "LA"} or (
                transposed.mode == "P" and "transparency" in transposed.info
            ):
                rgba = transposed.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.split()[3])
                clean = Image.frombytes("RGB", bg.size, bg.tobytes())
            else:
                rgb = transposed.convert("RGB")
                clean = Image.frombytes("RGB", rgb.size, rgb.tobytes())
            clean.save(dst, format="JPEG", quality=91 if screencap else 92, optimize=True, progressive=True)
        elif ext == ".png":
            mode = transposed.mode if transposed.mode in {"RGB", "RGBA", "L", "LA"} else "RGBA"
            converted = transposed.convert(mode)
            clean = Image.frombytes(mode, converted.size, converted.tobytes())
            clean.save(dst, format="PNG", optimize=True)
        else:
            raise ValueError(f"Unsupported image extension: {ext}")
    return True


def strip_binary_fallback(src: Path, dst: Path) -> None:
    """Zero-dependency pure-Python JPEG/PNG ancillary metadata chunk stripper."""
    data = src.read_bytes()
    ext = dst.suffix.lower()

    if ext in {".jpg", ".jpeg"}:
        if not data.startswith(b"\xff\xd8"):
            raise ValueError(f"{src} is not a valid JPEG file.")
        out = bytearray(b"\xff\xd8")
        idx = 2
        length = len(data)
        while idx + 1 < length:
            if data[idx] != 0xFF:
                raise ValueError(f"Malformed JPEG marker alignment at byte {idx} in {src}.")
            while idx < length and data[idx] == 0xFF:
                idx += 1
            if idx >= length:
                break
            marker = data[idx]
            idx += 1
            if marker == 0xD9:
                out.extend(b"\xff\xd9")
                break
            if marker == 0xD8 or (0xD0 <= marker <= 0xD7) or marker == 0x01:
                out.extend(bytes([0xFF, marker]))
                continue
            if marker == 0xDA:  # SOS + entropy-coded pixel data to EOF
                out.extend(b"\xff\xda")
                out.extend(data[idx:])
                break
            if idx + 2 > length:
                raise ValueError(f"Truncated JPEG segment in {src}.")
            seg_len = struct.unpack(">H", data[idx : idx + 2])[0]
            if seg_len < 2 or idx + seg_len > length:
                raise ValueError(f"Invalid JPEG segment length in {src}.")
            # Drop APP1..APP15 (0xE1..0xEF) and COM (0xFE); retain APP0 (JFIF) & codec tables
            if not ((0xE1 <= marker <= 0xEF) or marker == 0xFE):
                out.extend(bytes([0xFF, marker]))
                out.extend(data[idx : idx + seg_len])
            idx += seg_len
        dst.write_bytes(bytes(out))

    elif ext == ".png":
        if not data.startswith(PNG_SIGNATURE):
            raise ValueError(f"{src} is not a valid PNG file.")
        out = bytearray(PNG_SIGNATURE)
        idx = 8
        length = len(data)
        while idx + 8 <= length:
            chunk_len = struct.unpack(">I", data[idx : idx + 4])[0]
            chunk_type = data[idx + 4 : idx + 8]
            chunk_data = data[idx + 8 : idx + 8 + chunk_len]
            chunk_end = idx + 12 + chunk_len
            if chunk_end > length:
                raise ValueError(f"Truncated PNG chunk in {src}.")
            if chunk_type in PNG_ALLOWED_CHUNKS:
                crc = zlib.crc32(chunk_type)
                crc = zlib.crc32(chunk_data, crc) & 0xFFFFFFFF
                out.extend(struct.pack(">I", chunk_len))
                out.extend(chunk_type)
                out.extend(chunk_data)
                out.extend(struct.pack(">I", crc))
            if chunk_type == b"IEND":
                break
            idx = chunk_end
        dst.write_bytes(bytes(out))
    else:
        raise ValueError(f"Unsupported image extension: {ext}. Expected .jpg, .jpeg, or .png.")


def sanitize_file(src: Path, dst: Path, *, screencap: bool = False, max_width: int = 1080) -> str:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if strip_with_pillow(src, dst, screencap=screencap, max_width=max_width):
        engine = "pillow-screencap-1080" if screencap else "pillow-pixel-rebuild"
    else:
        strip_binary_fallback(src, dst)
        engine = "stdlib-chunk-sanitizer"
    markers = inspect_metadata_markers(dst.read_bytes(), dst.suffix)
    if markers:
        raise RuntimeError(f"Post-sanitization verification failed on {dst}: {markers}")
    return engine


def iter_images(targets: list[str]) -> list[Path]:
    files: list[Path] = []
    for raw in targets:
        p = Path(raw)
        if p.is_dir():
            for ext in ("*.jpg", "*.jpeg", "*.png", "*.JPG", "*.JPEG", "*.PNG"):
                files.extend(sorted(p.rglob(ext)))
        elif p.is_file():
            files.append(p)
    return files


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Deterministic EXIF / XMP / IPTC / C2PA metadata sanitizer & verifier."
    )
    parser.add_argument("targets", nargs="+", help="Image file(s) or directory path(s).")
    parser.add_argument("-o", "--output", help="Output path (single-file mode only).")
    parser.add_argument(
        "--screencap",
        action="store_true",
        help="Apply mobile-screen viewport trim + Lanczos resample (default 1080px width) before rebuilding raw pixel buffer.",
    )
    parser.add_argument(
        "--max-width",
        type=int,
        default=1080,
        help="Target mobile screen width for --screencap (default: 1080).",
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Verify that target image(s) contain zero EXIF/XMP/IPTC/C2PA metadata chunks.",
    )
    args = parser.parse_args(argv)

    if args.verify:
        images = iter_images(args.targets)
        dirty = 0
        for img in images:
            markers = inspect_metadata_markers(img.read_bytes(), img.suffix)
            if markers:
                dirty += 1
                print(f"FAIL {img}: metadata residue detected -> {', '.join(markers)}")
            else:
                print(f"CLEAN {img}")
        return 1 if dirty else 0

    if args.output and len(args.targets) != 1:
        parser.error("--output may only be used with a single input image.")

    images = iter_images(args.targets)
    if not images:
        print("No matching .jpg/.jpeg/.png files found.", file=sys.stderr)
        return 1

    for img in images:
        dst = Path(args.output) if args.output else img
        engine = sanitize_file(img, dst, screencap=args.screencap, max_width=args.max_width)
        print(f"SANITIZED {dst} (engine={engine})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
