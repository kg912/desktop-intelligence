"""specs/agent-harness-reliability.md section 7: the acceptance fixture repository, written into a temporary folder.
A README of about 19,000 characters that links FEATURES.md, INSTALLATION.md and CHANGELOG.md; stale content
("Version 1.0"); six small PNGs, one misspelled (sanbox.png); a docs/ folder the README does not link.
Not a test file (no test_ prefix)."""
from pathlib import Path

PNG = bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3])
LINKED = ("FEATURES.md", "INSTALLATION.md", "CHANGELOG.md")
IMAGES = ("logo.png", "chat.png", "settings.png", "agents.png", "shell.png", "sanbox.png")


def filler(title: str, chars: int) -> str:
    lines, n = [], 0
    while n < chars:
        line = f"{title} paragraph {len(lines)}: this describes Version 1.0 behaviour that is now out of date.\n"
        lines.append(line)
        n += len(line)
    return "".join(lines)


def build(root: Path) -> dict[str, Path]:
    root.mkdir(parents=True, exist_ok=True)
    head = ("# Project\n\nVersion 1.0\n\nSee [Features](FEATURES.md), [Installation](INSTALLATION.md) and "
            "[Changelog](CHANGELOG.md).\n\n![Sandbox](app_images/sanbox.png)\n\n")
    (root / "README.md").write_text(head + filler("README", 19_000 - len(head)))
    for name in LINKED:
        (root / name).write_text(f"# {name[:-3].title()}\n\nVersion 1.0\n\n" + filler(name[:-3], 6_000))
    (root / "docs").mkdir(exist_ok=True)
    (root / "docs" / "internal.md").write_text("# Internal notes\n\nNot linked from the README.\n")
    for i in range(1, 13):
        (root / "docs" / f"page{i:02}.md").write_text(f"# Page {i}\n\nAn unlinked page.\n")
    (root / "app_images").mkdir(exist_ok=True)
    for name in IMAGES:
        (root / "app_images" / name).write_bytes(PNG)
    return {"root": root, "readme": root / "README.md", **{n: root / n for n in LINKED}}
