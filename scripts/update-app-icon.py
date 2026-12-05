#!/usr/bin/env python3
"""
Update all FindMyThing app icons (Expo, Android adaptive + mipmaps, Web favicons,
Google Play 512px) from a single source image and bump cache-busting versions.

Usage:
  python scripts/update-app-icon.py <source-image-path>
  npm run update-icon -- findmything-icon-2.png
"""

import os
import re
import sys
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def resolve_source_path() -> str:
    if len(sys.argv) > 1 and sys.argv[1].strip():
        candidate = sys.argv[1].strip()
        if not os.path.isabs(candidate):
            candidate = os.path.join(ROOT, candidate)
        if os.path.exists(candidate):
            return candidate
        raise FileNotFoundError(f"Source icon image not found: {candidate}")

    # Default: pick latest findmything-icon-*.png in project root
    root_icons = sorted(
        f for f in os.listdir(ROOT)
        if re.match(r"^findmything-icon-\d+\.(png|jpg|jpeg|webp)$", f, re.I)
    )
    if root_icons:
        return os.path.join(ROOT, root_icons[-1])
    raise FileNotFoundError("Pass an icon image path, e.g. python scripts/update-app-icon.py findmything-icon-2.png")


def center_crop_square(img: Image.Image) -> Image.Image:
    w, h = img.size
    if w == h:
        return img
    side = min(w, h)
    left = (w - side) // 2
    top = (h - side) // 2
    return img.crop((left, top, left + side, top + side))


def make_bilinear_gradient(tl, tr, bl, br, size: int) -> Image.Image:
    grad = Image.new("RGBA", (size, size))
    px = grad.load()
    denom = max(1, size - 1)
    for y in range(size):
        fy = y / denom
        for x in range(size):
            fx = x / denom
            r = int(tl[0] * (1 - fx) * (1 - fy) + tr[0] * fx * (1 - fy) + bl[0] * (1 - fx) * fy + br[0] * fx * fy)
            g = int(tl[1] * (1 - fx) * (1 - fy) + tr[1] * fx * (1 - fy) + bl[1] * (1 - fx) * fy + br[1] * fx * fy)
            b = int(tl[2] * (1 - fx) * (1 - fy) + tr[2] * fx * (1 - fy) + bl[2] * (1 - fx) * fy + br[2] * fx * fy)
            px[x, y] = (r, g, b, 255)
    return grad


def make_adaptive_foreground(src: Image.Image, size: int, inner_ratio: float = 0.76) -> Image.Image:
    inner_size = int(round(size * inner_ratio))
    fg_src = src.resize((inner_size, inner_size), Image.Resampling.LANCZOS)

    mask = Image.new("L", (inner_size, inner_size), 0)
    draw = ImageDraw.Draw(mask)
    margin = max(2, int(inner_size * 0.02))
    radius = int(inner_size * 0.20)
    draw.rounded_rectangle(
        [margin, margin, inner_size - margin - 1, inner_size - margin - 1],
        radius=radius,
        fill=255,
    )
    mask = mask.filter(ImageFilter.GaussianBlur(radius=max(1.5, inner_size * 0.022)))
    fg_src.putalpha(mask)

    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    offset = (size - inner_size) // 2
    canvas.paste(fg_src, (offset, offset), fg_src)
    return canvas


def make_circle_icon(src: Image.Image, size: int) -> Image.Image:
    scale = 4
    s = size * scale
    big = src.resize((s, s), Image.Resampling.LANCZOS)
    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, s - 1, s - 1], fill=255)
    big.putalpha(mask)
    return big.resize((size, size), Image.Resampling.LANCZOS)


def make_rounded_icon(src: Image.Image, size: int, radius_ratio: float = 0.20) -> Image.Image:
    scale = 4
    s = size * scale
    big = src.resize((s, s), Image.Resampling.LANCZOS)
    mask = Image.new("L", (s, s), 0)
    r = int(s * radius_ratio)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=255)
    big.putalpha(mask)
    return big.resize((size, size), Image.Resampling.LANCZOS)


def update_colors_xml(avg_hex: str) -> None:
    colors_path = os.path.join(ROOT, "android", "app", "src", "main", "res", "values", "colors.xml")
    if not os.path.exists(colors_path):
        return
    with open(colors_path, "r", encoding="utf-8") as f:
        content = f.read()
    updated = re.sub(
        r'(<color name="iconBackground">)[^<]+(</color>)',
        rf"\g<1>{avg_hex}\g<2>",
        content,
    )
    if updated != content:
        with open(colors_path, "w", encoding="utf-8") as f:
            f.write(updated)


def bump_web_cache_versions() -> int:
    targets = [
        os.path.join(ROOT, "public", "manifest.json"),
        os.path.join(ROOT, "scripts", "post-build.js"),
    ]
    current_v = 1
    for path in targets:
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                matches = [int(m) for m in re.findall(r"\?v=(\d+)", f.read())]
                if matches:
                    current_v = max(current_v, max(matches))

    next_v = current_v + 1
    for path in targets:
        if not os.path.exists(path):
            continue
        with open(path, "r", encoding="utf-8") as f:
            content = f.read()
        updated = re.sub(r"\?v=\d+", f"?v={next_v}", content)
        if updated != content:
            with open(path, "w", encoding="utf-8") as f:
                f.write(updated)
    return next_v


def main() -> None:
    src_path = resolve_source_path()
    src = center_crop_square(Image.open(src_path).convert("RGBA"))
    w, h = src.size

    inset = max(4, int(w * 0.015))
    tl = src.getpixel((inset, inset))[:3]
    tr = src.getpixel((w - inset - 1, inset))[:3]
    bl = src.getpixel((inset, h - inset - 1))[:3]
    br = src.getpixel((w - inset - 1, h - inset - 1))[:3]
    avg_rgb = tuple(sum(c[i] for c in (tl, tr, bl, br)) // 4 for i in range(3))
    avg_hex = "#{:02X}{:02X}{:02X}".format(*avg_rgb)

    icon_1024 = src.resize((1024, 1024), Image.Resampling.LANCZOS).convert("RGB")
    icon_512 = src.resize((512, 512), Image.Resampling.LANCZOS).convert("RGB")
    fav_64 = src.resize((64, 64), Image.Resampling.LANCZOS)
    bg_1024 = make_bilinear_gradient(tl, tr, bl, br, 1024).convert("RGB")
    fg_1024 = make_adaptive_foreground(src, 1024, 0.76)

    for p in [
        os.path.join(ROOT, "assets", "images", "icon.png"),
        os.path.join(ROOT, "public", "icon.png"),
        os.path.join(ROOT, "public", "apple-touch-icon.png"),
    ]:
        icon_1024.save(p, "PNG", optimize=True)

    for p in [
        os.path.join(ROOT, "assets", "images", "google-play-icon-512.png"),
        os.path.join(ROOT, "public", "google-play-icon-512.png"),
    ]:
        icon_512.save(p, "PNG", optimize=True)

    for p in [
        os.path.join(ROOT, "assets", "images", "favicon.png"),
        os.path.join(ROOT, "public", "favicon.png"),
    ]:
        fav_64.save(p, "PNG", optimize=True)

    fav_64.save(
        os.path.join(ROOT, "public", "favicon.ico"),
        format="ICO",
        sizes=[(16, 16), (32, 32), (48, 48), (64, 64)],
    )

    bg_1024.save(os.path.join(ROOT, "assets", "images", "android-icon-background.png"), "PNG", optimize=True)
    fg_1024.save(os.path.join(ROOT, "assets", "images", "android-icon-foreground.png"), "PNG", optimize=True)

    densities = {
        "mipmap-mdpi": (48, 108),
        "mipmap-hdpi": (72, 162),
        "mipmap-xhdpi": (96, 216),
        "mipmap-xxhdpi": (144, 324),
        "mipmap-xxxhdpi": (192, 432),
    }
    res_dir = os.path.join(ROOT, "android", "app", "src", "main", "res")
    for folder, (legacy_sz, fg_sz) in densities.items():
        out_dir = os.path.join(res_dir, folder)
        make_rounded_icon(src, legacy_sz, 0.20).save(os.path.join(out_dir, "ic_launcher.png"), "PNG", optimize=True)
        make_circle_icon(src, legacy_sz).save(os.path.join(out_dir, "ic_launcher_round.png"), "PNG", optimize=True)
        fg_1024.resize((fg_sz, fg_sz), Image.Resampling.LANCZOS).save(
            os.path.join(out_dir, "ic_launcher_foreground.png"), "PNG", optimize=True
        )

    update_colors_xml(avg_hex)
    next_v = bump_web_cache_versions()
    print(f"Updated all icons from {os.path.basename(src_path)} ({w}x{h})")
    print(f"Android iconBackground: {avg_hex}, Web cache-bust version: v={next_v}")


if __name__ == "__main__":
    main()
