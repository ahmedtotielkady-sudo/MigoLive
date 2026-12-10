#!/usr/bin/env python3
from pathlib import Path
import shutil

source = Path("assets/migo-motion.css")
web_root = Path("www")
if not source.is_file() or not (web_root / "index.html").is_file():
    raise SystemExit("Missing Migo Live motion stylesheet or web build directory")

assets = web_root / "assets"
assets.mkdir(parents=True, exist_ok=True)
shutil.copy2(source, assets / source.name)

def add_link(path: Path, href: str):
    html = path.read_text(encoding="utf-8")
    marker = 'href="' + href + '"'
    if marker in html:
        return
    tag = '<link rel="stylesheet" href="' + href + '" data-migo-motion="v1">'
    if "</head>" not in html:
        raise SystemExit(f"Missing closing head tag in {path}")
    html = html.replace("</head>", tag + "\\n</head>", 1)
    path.write_text(html, encoding="utf-8")

add_link(web_root / "index.html", "assets/migo-motion.css")
wheel = web_root / "wheel-animals.html"
if wheel.is_file():
    add_link(wheel, "assets/migo-motion.css")
games = web_root / "games"
if games.is_dir():
    for game in sorted(games.glob("*.html")):
        add_link(game, "../assets/migo-motion.css")
print("Applied lightweight CSS motion to the app and standalone game screens")
