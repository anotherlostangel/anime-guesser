from __future__ import annotations

from pathlib import Path
import random


OUT_DIR = Path("public/avatars")
SIZE = 256
COUNT = 10

BACKGROUND_COLORS = [
    "#1f2833",
    "#0b132b",
    "#1b1f3b",
    "#182032",
    "#101820",
    "#2b2d42",
]

SHAPE_COLORS = [
    "#ff6b6b",
    "#ffd166",
    "#06d6a0",
    "#4cc9f0",
    "#90be6d",
    "#f3722c",
    "#f94144",
    "#577590",
    "#43aa8b",
    "#f9c74f",
]


def build_avatar(seed: int) -> str:
    rng = random.Random(seed)
    bg = rng.choice(BACKGROUND_COLORS)
    svg_lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{SIZE}" height="{SIZE}" viewBox="0 0 {SIZE} {SIZE}">',
        f'<rect width="{SIZE}" height="{SIZE}" fill="{bg}"/>',
    ]

    for _ in range(6):
        color = rng.choice(SHAPE_COLORS)
        cx = rng.randint(-20, SIZE + 20)
        cy = rng.randint(-20, SIZE + 20)
        radius = rng.randint(18, 90)
        opacity = rng.uniform(0.35, 0.85)
        svg_lines.append(
            f'<circle cx="{cx}" cy="{cy}" r="{radius}" fill="{color}" opacity="{opacity:.2f}"/>'
        )

    for _ in range(4):
        color = rng.choice(SHAPE_COLORS)
        x = rng.randint(-30, SIZE - 20)
        y = rng.randint(-30, SIZE - 20)
        width = rng.randint(40, 150)
        height = rng.randint(40, 150)
        angle = rng.randint(0, 360)
        opacity = rng.uniform(0.2, 0.6)
        svg_lines.append(
            f'<rect x="{x}" y="{y}" width="{width}" height="{height}" fill="{color}" opacity="{opacity:.2f}" transform="rotate({angle} {x + width / 2:.1f} {y + height / 2:.1f})"/>'
        )

    for _ in range(3):
        color = rng.choice(SHAPE_COLORS)
        points = []
        for _ in range(5):
            px = rng.randint(-15, SIZE + 15)
            py = rng.randint(-15, SIZE + 15)
            points.append(f"{px},{py}")
        opacity = rng.uniform(0.25, 0.7)
        svg_lines.append(
            f'<polygon points="{" ".join(points)}" fill="{color}" opacity="{opacity:.2f}"/>'
        )

    svg_lines.append("</svg>")
    return "\n".join(svg_lines)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for index in range(1, COUNT + 1):
        avatar_name = f"avatar-{index:02d}.svg"
        svg = build_avatar(2026 + index * 111)
        (OUT_DIR / avatar_name).write_text(svg, encoding="utf-8")
        print(f"generated {avatar_name}")


if __name__ == "__main__":
    main()
