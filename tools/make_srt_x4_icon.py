#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SRT×4 바탕화면 아이콘 생성 — 멀티 해상도 Windows .ico + 미리보기 PNG.

디자인: 딥 네이비(#0F1B33) 둥근 사각형 + 골드(#D4AF37) 테두리,
2×2 모니터 그리드(좌상단 밝은 블루 포인트) + 두꺼운 'SRT×4' 텍스트.
작은 크기(16/32)는 글자가 뭉개지므로 그리드를 키우고 '×4'만 크게 남긴다.
"""
import os
import struct
from PIL import Image, ImageDraw, ImageFont

NAVY_TOP = (11, 21, 38)
NAVY_BOT = (22, 40, 74)
NAVY = (15, 27, 51)          # #0F1B33
GOLD = (212, 175, 55)        # #D4AF37
GOLD_LIGHT = (240, 208, 106)
BLUE = (79, 195, 247)        # #4FC3F7
BLUE_DEEP = (30, 120, 200)
WHITE = (247, 245, 239)
PANEL = (23, 41, 74)

FONT_BOLD = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
SS = 8  # 슈퍼샘플링 배율


def rr(draw, box, radius, fill=None, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def bg(size):
    """세로 그라데이션 + 둥근 모서리 배경."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    grad = Image.new("RGBA", (1, size))
    for y in range(size):
        t = y / max(1, size - 1)
        # 위쪽은 살짝 밝게, 아래로 갈수록 딥 네이비
        c = tuple(int(NAVY_TOP[i] + (NAVY_BOT[i] - NAVY_TOP[i]) * (t ** 0.85)) for i in range(3))
        grad.putpixel((0, y), c + (255,))
    grad = grad.resize((size, size))
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.225), fill=255)
    img.paste(grad, (0, 0), mask)
    return img


def font_fit(text, target_w, start_px, font_path=FONT_BOLD):
    """target_w 폭에 맞는 최대 글자 크기."""
    px = start_px
    while px > 4:
        f = ImageFont.truetype(font_path, px)
        w = f.getbbox(text)[2] - f.getbbox(text)[0]
        if w <= target_w:
            return f, w
        px -= 1
    return ImageFont.truetype(font_path, 5), 0


def draw_grid(d, size, x0, y0, gw, gh, stroke, radius_ratio=0.06):
    gap = gw * 0.055
    pw = (gw - gap) / 2.0
    ph = (gh - gap) / 2.0
    r = int(pw * radius_ratio * 2)
    cells = [(0, 0), (1, 0), (0, 1), (1, 1)]
    for (cx, cy) in cells:
        x = x0 + cx * (pw + gap)
        y = y0 + cy * (ph + gap)
        box = [x, y, x + pw, y + ph]
        if (cx, cy) == (0, 0):
            # 밝은 블루 포인트 칸(살아 있는 화면)
            rr(d, box, r, fill=BLUE_DEEP, outline=GOLD, width=stroke)
            inner = [box[0] + stroke * 1.6, box[1] + stroke * 1.6, box[2] - stroke * 1.6, box[3] - stroke * 1.6]
            rr(d, inner, max(1, r - stroke), fill=BLUE)
        else:
            rr(d, box, r, fill=PANEL, outline=GOLD, width=stroke)


def draw_text(d, size, text_parts, cy, max_w, start_px, shadow=True):
    """text_parts: [(글자, 색)] — 한 줄로 이어 그린다(가운데 정렬)."""
    full = "".join(t for t, _ in text_parts)
    f, _ = font_fit(full, max_w, start_px)
    widths = []
    for t, _ in text_parts:
        b = f.getbbox(t)
        widths.append(b[2] - b[0])
    total = sum(widths)
    asc, desc = f.getmetrics()
    x = (size - total) / 2.0
    # 세로: 글자 상자 중심을 cy에
    b0 = f.getbbox(full)
    y = cy - (b0[1] + b0[3]) / 2.0
    for (t, col), w in zip(text_parts, widths):
        if shadow:
            d.text((x + max(1, size * 0.004), y + max(1, size * 0.005)), t, font=f, fill=(0, 0, 0, 150))
        d.text((x, y), t, font=f, fill=col)
        x += w


def make(size):
    S = size * SS
    img = bg(S)
    d = ImageDraw.Draw(img)

    # 골드 안쪽 테두리 (16px는 자리가 없어 생략)
    if size >= 32:
        inset = S * 0.045
        rr(d, [inset, inset, S - inset, S - inset], int(S * 0.175),
           outline=GOLD, width=max(2, int(S * 0.013)))

    if size >= 64:
        # 그리드 (위쪽 절반) + 아래 'SRT×4'
        gw = S * 0.64
        gh = S * 0.38
        x0 = (S - gw) / 2.0
        y0 = S * 0.150
        draw_grid(d, S, x0, y0, gw, gh, max(2, int(S * 0.016)))
        # 텍스트
        draw_text(d, S, [("SRT", WHITE), ("×4", GOLD_LIGHT)],
                  cy=S * 0.725, max_w=S * 0.78, start_px=int(S * 0.30))
    elif size == 48:
        gw = S * 0.70
        gh = S * 0.42
        x0 = (S - gw) / 2.0
        y0 = S * 0.120
        draw_grid(d, S, x0, y0, gw, gh, max(2, int(S * 0.020)))
        draw_text(d, S, [("SRT", WHITE), ("×4", GOLD_LIGHT)],
                  cy=S * 0.720, max_w=S * 0.80, start_px=int(S * 0.26))
    elif size == 32:
        gw = S * 0.76
        gh = S * 0.42
        x0 = (S - gw) / 2.0
        y0 = S * 0.095
        draw_grid(d, S, x0, y0, gw, gh, max(2, int(S * 0.024)))
        draw_text(d, S, [("×4", GOLD_LIGHT)],
                  cy=S * 0.700, max_w=S * 0.52, start_px=int(S * 0.40), shadow=False)
    else:  # 16 — 글자는 뭉개져서 넣지 않고, 2×2 그리드만 크게
        gw = S * 0.78
        gh = S * 0.72
        x0 = (S - gw) / 2.0
        y0 = (S - gh) / 2.0
        draw_grid(d, S, x0, y0, gw, gh, max(2, int(S * 0.055)))

    return img.resize((size, size), Image.LANCZOS)


def bmp_entry(img):
    """ICO 안의 BMP(DIB) 프레임: BITMAPINFOHEADER(높이 2배) + BGRA(아래→위) + AND 마스크."""
    w, h = img.size
    px = img.convert("RGBA")
    header = struct.pack("<IiiHHIIiiII", 40, w, h * 2, 1, 32, 0, 0, 0, 0, 0, 0)
    rows = []
    for y in range(h - 1, -1, -1):
        row = bytearray()
        for x in range(w):
            r, g, b, a = px.getpixel((x, y))
            row += bytes((b, g, r, a))
        rows.append(bytes(row))
    and_mask = b"\x00" * (((w + 31) // 32) * 4 * h)
    return header + b"".join(rows) + and_mask


def png_entry(img):
    import io
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def write_ico(path, frames):
    """frames: [(size, bytes)] — 32bpp BMP, 256은 PNG."""
    n = len(frames)
    out = struct.pack("<HHH", 0, 1, n)
    offset = 6 + 16 * n
    directory = b""
    body = b""
    for size, data in frames:
        dim = 0 if size >= 256 else size
        directory += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset + len(body))
        body += data
    with open(path, "wb") as f:
        f.write(out + directory + body)


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.dirname(here)
    dl = os.path.abspath(os.path.join(root, "..", "..", "downloads"))
    os.makedirs(dl, exist_ok=True)

    sizes = [16, 32, 48, 64, 128, 256]
    imgs = {s: make(s) for s in sizes}

    frames = []
    for s in sizes:
        frames.append((s, png_entry(imgs[s]) if s >= 128 else bmp_entry(imgs[s])))

    ico_path = os.path.join(root, "files", "srt-x4.ico")
    write_ico(ico_path, frames)

    # 미리보기 시트 — 실제 크기 + 확대(픽셀 그대로) + 256 원본
    KO = "/usr/share/fonts/pickle-hwp/NotoSansCJKkr-Regular.otf"
    f_lbl = ImageFont.truetype(KO, 15)
    f_hdr = ImageFont.truetype(KO, 24)
    f_sub = ImageFont.truetype(KO, 15)
    pads = 28
    W = 780
    H = 890
    sheet = Image.new("RGB", (W, H), (241, 238, 230))
    d = ImageDraw.Draw(sheet)
    d.text((pads, 20), "SRT×4  바탕화면 아이콘 미리보기", font=f_hdr, fill=(15, 27, 51))
    d.text((pads, 58), "Windows .ico — 16 · 32 · 48 · 64 · 128 · 256 px 여섯 크기 포함", font=f_sub, fill=(95, 95, 95))

    # 1) 실제 크기 행 (가운데 정렬, 256은 따로)
    y = 100
    x = pads
    for s in [16, 32, 48, 64, 128]:
        ic = imgs[s]
        box_x = x
        cell_w = max(s, 46)
        sheet.paste(ic, (box_x + (cell_w - s) // 2, y + (128 - s) // 2), ic)
        d.text((box_x, y + 128 + 10), f"{s} px", font=f_lbl, fill=(70, 70, 70))
        x += cell_w + 26

    # 2) 확대 행 — 16/32/48을 5배(픽셀 그대로)로
    d.text((pads, 268), "작은 크기 확대 (픽셀 그대로 5배) — 16 · 32 · 48 px", font=f_sub, fill=(95, 95, 95))
    y = 296
    x = pads + 6
    for s in [16, 32, 48]:
        z = imgs[s].resize((s * 5, s * 5), Image.NEAREST)
        sheet.paste(z, (x, y))
        d.text((x, y + s * 5 + 8), f"{s} px ×5", font=f_lbl, fill=(70, 70, 70))
        x += s * 5 + 34

    # 3) 256 원본 + 32px 실제 크기
    d.text((pads, 570), "256 px 원본", font=f_sub, fill=(95, 95, 95))
    sheet.paste(imgs[256], (pads + 6, 596), imgs[256])

    sheet.save(os.path.join(dl, "srt-x4-preview.png"))

    # 파일별 낱장 PNG(검증·재사용용)
    os.makedirs(os.path.join(root, "icons", "srt-x4"), exist_ok=True)
    for s in sizes:
        imgs[s].save(os.path.join(root, "icons", "srt-x4", f"srt-x4-{s}.png"))

    print("ico:", ico_path, os.path.getsize(ico_path), "bytes")
    print("preview:", os.path.join(dl, "srt-x4-preview.png"))


if __name__ == "__main__":
    main()
