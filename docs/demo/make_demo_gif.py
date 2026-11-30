"""Renders the Away Mode README demo GIF: a Claude Code terminal (left) and a phone chat (right).

An illustration of the real flow, using the bot's exact wording from relay.ts and deliver.ts.
Usage (Windows, needs Pillow): python docs/demo/make_demo_gif.py docs/demo/away-mode-demo.gif
"""
import sys

from PIL import Image, ImageDraw, ImageFont

W, H = 800, 450
FONTS = "C:/Windows/Fonts/"
mono = ImageFont.truetype(FONTS + "consola.ttf", 13)
mono_b = ImageFont.truetype(FONTS + "consolab.ttf", 13)
ui = ImageFont.truetype(FONTS + "segoeui.ttf", 13)
ui_b = ImageFont.truetype(FONTS + "segoeuib.ttf", 13)
ui_s = ImageFont.truetype(FONTS + "segoeui.ttf", 11)
cap = ImageFont.truetype(FONTS + "segoeuib.ttf", 16)

BG, TERM, TERM_FG, DIM = "#f4f1ea", "#1e1e1e", "#e6e6e6", "#8a8a8a"
ORANGE, GREEN, PHONE, BOT_BG, ME_BG = "#d97757", "#7ec699", "#ffffff", "#eef0f3", "#dbe7ff"

CARD = ["Permission needed", "Bash: Run the staging migration", "npm run migrate -- --env staging",
        'Reply "yes kqzta" or "no kqzta".']
DONE = ["Done", "Staging migrated, 3 tables changed,", "tests pass."]


def terminal(d, lines):
    d.rounded_rectangle((20, 20, 470, 390), 10, fill=TERM)
    for i, c in enumerate(["#ff5f57", "#febc2e", "#28c840"]):
        d.ellipse((34 + i * 18, 32, 44 + i * 18, 42), fill=c)
    d.text((100, 29), "claude  ~/order-portal", font=mono, fill=DIM)
    y = 60
    for text, color, bold in lines:
        d.text((36, y), text, font=mono_b if bold else mono, fill=color)
        y += 20


def bubble(d, y, lines, mine=False):
    """Draws one chat bubble from y; returns the y below it."""
    w = max(d.textlength(t, font=ui_b if i == 0 and not mine else ui) for i, t in enumerate(lines)) + 20
    h = 18 * len(lines) + 12
    x = 768 - w if mine else 540
    d.rounded_rectangle((x, y, x + w, y + h), 10, fill=ME_BG if mine else BOT_BG)
    for i, t in enumerate(lines):
        d.text((x + 10, y + 6 + i * 18), t, font=ui_b if i == 0 and not mine else ui, fill="#1f2328")
    return y + h + 10


def phone(d, msgs, typing=""):
    d.rounded_rectangle((500, 14, 784, 396), 26, fill="#2b2b2b")
    d.rounded_rectangle((508, 22, 776, 388), 20, fill=PHONE)
    d.ellipse((520, 34, 544, 58), fill="#e8833a")
    d.ellipse((526, 39, 539, 52), fill="white")  # crescent moon: a white disc...
    d.ellipse((530, 37, 543, 50), fill="#e8833a")  # ...cut by an offset orange one
    d.text((552, 32), "Away Mode", font=ui_b, fill="#1f2328")
    d.text((552, 48), "bot", font=ui_s, fill=DIM)
    d.line((508, 66, 776, 66), fill="#e5e5e5")
    while msgs and 76 + sum(18 * len(m[1]) + 22 + (15 if m[0] == "bot" else 0) for m in msgs) > 345:
        msgs = msgs[1:]  # scroll: the oldest message leaves the top, like a real chat
    y = 76
    for who, lines in msgs:
        if who == "bot":
            d.text((540, y), "[Claude · order-portal]", font=ui_s, fill=DIM)
            y += 15
        y = bubble(d, y, lines, mine=who == "me")
    d.rounded_rectangle((518, 350, 766, 378), 14, outline="#d0d0d0", fill="#fafafa")
    d.text((530, 356), typing or "Type a reply", font=ui, fill="#1f2328" if typing else "#a0a0a0")


def frame(term, msgs, caption, typing=""):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    terminal(d, term)
    phone(d, msgs, typing)
    d.text((20, 408), caption, font=cap, fill="#1f2328")
    d.text((W - 20, 432), "Illustration of the real flow", font=ui_s, fill=DIM, anchor="rs")
    return img


def story():
    """Yields (frame, milliseconds) for the whole demo."""
    t = [("> migrate staging and run the tests", TERM_FG, True), ("", TERM_FG, False),
         ("● Reading migrations/ (3 files)", DIM, False)]
    ask = t + [("● Bash(npm run migrate -- --env staging)", ORANGE, False),
               ("  Waiting for approval: sent to Teams", ORANGE, False)]
    yield frame(t, [], "You're at lunch. Claude keeps working."), 2500
    yield frame(ask, [], "It needs your OK to run a command."), 1500
    card = [("bot", CARD)]
    yield frame(ask, card, "The approval lands on your phone."), 3000
    for n in range(1, len("yes kqzta") + 1):
        yield frame(ask, card, "Reply with the 5-letter id.", "yes kqzta"[:n]), 120
    sent = card + [("me", ["yes kqzta"])]
    yield frame(ask, sent, "Reply with the 5-letter id."), 700
    ok = sent + [("bot", ["Approved."])]
    run = ask[:-1] + [("  ● Approved from Teams", GREEN, False)]
    yield frame(run, ok, "Claude carries on straight away."), 2200
    work = run + [("● Running tests… 148 passed", DIM, False)]
    yield frame(work, ok, "Claude carries on straight away."), 2000
    fin = work + [("", TERM_FG, False), ("● Staging migrated, 3 tables changed", GREEN, True)]
    yield frame(fin, ok + [("bot", DONE)], "And tells you when it's done."), 4500


def main(out):
    frames, durs = zip(*story())
    pal = [f.convert("P", palette=Image.ADAPTIVE, colors=64) for f in frames]
    pal[0].save(out, save_all=True, append_images=pal[1:], duration=list(durs), loop=0, optimize=True)
    print(f"{out}: {len(frames)} frames, {sum(durs) / 1000:.1f}s")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "away-mode-demo.gif")
