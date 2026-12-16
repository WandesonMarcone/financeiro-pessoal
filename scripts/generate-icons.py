#!/usr/bin/env python3
"""Gera os ícones PWA do Fluxo a partir da identidade visual do app.

Mesma marca da barra lateral: quadrado arredondado lima (#dff16c) com
o "F" escuro (#203631) sobre o fundo escuro do app. Sem marca nova.
Rode de novo só se a identidade mudar:

    python3 scripts/generate-icons.py

Saídas em public/icons/: 192, 512, maskable 512 e apple-touch 180.
O maskable mantém o desenho dentro da zona segura (80% centrais).
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "icons"
DARK = (32, 54, 49)      # #203631
LIME = (223, 241, 108)   # #dff16c
FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]


def font(size: int) -> ImageFont.FreeTypeFont:
    for candidate in FONT_CANDIDATES:
        if Path(candidate).exists():
            return ImageFont.truetype(candidate, size)
    return ImageFont.load_default(size)


def draw_icon(size: int, maskable: bool = False) -> Image.Image:
    # Supersampling para a borda arredondada sair limpa.
    scale = 4
    canvas = size * scale
    image = Image.new("RGB", (canvas, canvas), DARK)
    draw = ImageDraw.Draw(image)
    # Quadrado lima: no maskable fica dentro da zona segura de 80%.
    margin = canvas * (0.22 if maskable else 0.16)
    box = [margin, margin, canvas - margin, canvas - margin]
    radius = (box[2] - box[0]) * 0.30
    draw.rounded_rectangle(box, radius=radius, fill=LIME)
    letter_font = font(int((box[2] - box[0]) * 0.62))
    draw.text(
        (canvas / 2, canvas / 2),
        "F",
        font=letter_font,
        fill=DARK,
        anchor="mm",
    )
    return image.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    targets = [
        ("icon-192.png", draw_icon(192)),
        ("icon-512.png", draw_icon(512)),
        ("maskable-512.png", draw_icon(512, maskable=True)),
        ("apple-touch-icon.png", draw_icon(180)),
    ]
    for name, image in targets:
        image.save(OUT / name, format="PNG", optimize=True)
        print(f"{name}: {image.size[0]}x{image.size[1]}")


if __name__ == "__main__":
    main()
