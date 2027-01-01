"""
Makes the link preview pictures (the card Discord, WhatsApp, X and others
show when someone posts a link to the website). 2 Nov 2026.

One picture per page, 1200 x 630, in assets/og/. views/partials/head.ejs
picks the one for each page (pages pass ogCard: '<name>'); any page that
doesn't pick one gets the home card.

Run with Python 3 and Pillow, from the website folder:
    python scripts/make_preview_cards.py <path to a .ttf of Fraunces Soft>
(The site only has the .woff2; fontTools turns it into a .ttf.)
Change the words in CARDS below and run it again to remake them.
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(HERE, "assets", "og")
W, H = 1200, 630

BG = (11, 14, 19)
TEXT = (242, 245, 249)
MUTED = (163, 174, 191)
FAINT = (131, 140, 155)
BLUE = (0, 128, 255)
ACCENT = (78, 130, 255)
CHIP_BG = (20, 26, 35)
CHIP_BORDER = (47, 76, 140)

# name, small label, big title (None = the wordmark), line under it
CARDS = [
    ("home", "Free CSGO matchmaking", None,
     "Free ranked 5v5 and Wingman 2v2 for the old CS:GO, on our own 128 tick servers."),
    ("features", "Features", "Everything in CS:GO Project",
     "Game modes, ranks, stats, the app, skins and trading, fair play and our Discord."),
    ("reviews", "Reviews", "What players say",
     "Reviews from our Discord and Trustpilot, all out of 5 stars."),
    ("news", "Updates", "News",
     "Every update since the beta, month by month."),
    ("guides", "Guides", "Guides",
     "Installing, setting up your account, ranks and how matchmaking works."),
    ("help", "Player help", "Help",
     "Install guide, start-up guide, chat commands and fixes for common problems."),
    ("privacy", "Legal", "Privacy Policy", "What we keep, why, and how to ask for it."),
    ("terms", "Legal", "Terms of Service", "The rules for using CS:GO Project."),
    ("eula", "Legal", "EULA", "The licence for the CS:GO Project app."),
    ("csgo-matchmaking", "Matchmaking", "CSGO matchmaking, still going",
     "Free ranked 5v5 and Wingman 2v2 on our own 128 tick servers."),
    ("how-to-play-csgo", "How to play", "How to play CSGO in 2026",
     "Get the old CSGO, pick how you want to play, and how to get into ours."),
    ("csgo-revival-project", "The project", "CS:GO, if it never ended",
     "A community project that kept working on the game we missed."),
    ("shop", "Memberships", "Supporter and Supporter+",
     "Highlight clips and more rewards when you play. They never change matchmaking or rating."),
]

CHIPS = ["Free to play", "Windows 10 and 11", "Anti-cheat required"]


def font(path, size, weight):
    f = ImageFont.truetype(path, size)
    try:
        f.set_variation_by_axes([min(144, max(9, size)), weight])
    except Exception:  # noqa: BLE001  (older FreeType: plain weight)
        pass
    return f


def wrap(draw, text, f, width):
    words, lines, line = text.split(), [], ""
    for word in words:
        test = (line + " " + word).strip()
        if draw.textlength(test, font=f) <= width:
            line = test
        else:
            lines.append(line)
            line = word
    if line:
        lines.append(line)
    return lines


# The background of a preview picture.
def background():
    photo = Image.open(os.path.join(HERE, "assets", "login_background.jpg")).convert("RGB")
    scale = H / photo.height
    photo = photo.resize((int(photo.width * scale), H), Image.LANCZOS)
    canvas = Image.new("RGB", (W, H), BG)
    canvas.paste(photo, (W - photo.width + 120, 0))
    # Dark on the left where the words go, fading into the picture on the right.
    shade = Image.new("L", (W, H))
    px = shade.load()
    for x in range(W):
        t = x / W
        a = 255 if t < 0.42 else int(255 * max(0.0, 1 - (t - 0.42) / 0.5) ** 1.4)
        a = max(a, 70)
        for y in range(H):
            px[x, y] = a
    canvas.paste(Image.new("RGB", (W, H), BG), (0, 0), shade)
    # A soft blue glow behind the words.
    glow = Image.new("RGB", (W, H), (0, 0, 0))
    ImageDraw.Draw(glow).ellipse((-260, 120, 520, 760), fill=(14, 40, 92))
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    canvas = Image.blend(canvas, Image.composite(glow, canvas, Image.new("L", (W, H), 255)), 0.0)
    return Image.composite(Image.eval(glow, lambda v: v), canvas, glow.convert("L").point(lambda v: min(160, v * 2)))


# Draws one preview picture.
def make(font_path, name, label, title, line):
    img = background()
    d = ImageDraw.Draw(img)
    left = 72

    # Logo and wordmark, top left (the home card has the big wordmark
    # instead, so only the logo there).
    logo = Image.open(os.path.join(HERE, "assets", "logo.png")).convert("RGBA").resize((56, 56), Image.LANCZOS)
    img.paste(logo, (left, 56), logo)
    if title is not None:
        mark = font(font_path, 30, 800)
        d.text((left + 72, 84), "CS:GO", font=mark, fill=TEXT, anchor="lm")
        d.text((left + 72 + d.textlength("CS:GO ", font=mark), 84), "PROJECT", font=mark, fill=BLUE, anchor="lm")

    # Small label.
    small = font(font_path, 22, 700)
    y = 160 if title is None else 196
    d.text((left, y), label.upper(), font=small, fill=FAINT)
    y += 44

    # Title (or the big wordmark on the home card).
    if title is None:
        big = font(font_path, 92, 800)
        d.text((left, y), "CS:GO", font=big, fill=TEXT)
        y += 90
        d.text((left, y), "PROJECT", font=big, fill=BLUE)
        y += 116
    else:
        size = 84 if len(title) <= 18 else 64
        big = font(font_path, size, 800)
        for part in wrap(d, title, big, 760):
            d.text((left, y), part, font=big, fill=TEXT)
            y += int(size * 1.08)
        y += 22

    # Line under it.
    body = font(font_path, 30, 500)
    lines = wrap(d, line, body, 700)
    chips_top = H - 76
    # Never let the words run into the chips along the bottom.
    while lines and y + 42 * len(lines) > chips_top - 24:
        lines = lines[:-1]
    for part in lines:
        d.text((left, y), part, font=body, fill=MUTED)
        y += 42
    if len(lines) < len(wrap(d, line, body, 700)):
        raise SystemExit(f"The words on the {name} card are too long to fit. Shorten them in CARDS.")

    # Chips along the bottom.
    chip = font(font_path, 20, 600)
    x, cy = left, H - 76
    for text in CHIPS + ["example.com"]:
        tw = d.textlength(text, font=chip)
        d.rounded_rectangle((x, cy, x + tw + 32, cy + 38), radius=19, fill=CHIP_BG, outline=CHIP_BORDER, width=1)
        d.text((x + 16, cy + 19), text, font=chip, fill=TEXT if text.endswith(".com") else MUTED, anchor="lm")
        x += tw + 32 + 12

    # Blue line along the bottom edge.
    d.rectangle((0, H - 6, W, H), fill=ACCENT)

    os.makedirs(OUT, exist_ok=True)
    img.save(os.path.join(OUT, f"{name}.jpg"), quality=88, optimize=True, progressive=True)


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    for card in CARDS:
        make(sys.argv[1], *card)
        print("made", card[0])


if __name__ == "__main__":
    main()
