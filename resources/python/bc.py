"""bc.py - chart styling helpers for the matplotlib worker (dark, editorial, no overlap).

Pre-imported by worker_harness.py as `bc`; model-written chart blocks use it without importing.
Design constraints, all imposed by the worker:
  * The engine calls plt.show/savefig/close as no-ops and saves the figure itself, so nothing here
    shows or saves anything.
  * Only the PNG (or an exception) goes back; print() output is discarded and chart errors are not
    sent back to the model. So every layout problem is FIXED here instead of reported, and helpers
    never raise on layout trouble (they fall back to a plain placement).
  * The engine runs plt.gcf().tight_layout() after the block. bc figures replace that method with a
    finalize hook, which re-checks label placement once everything has been drawn.
  * rcParams are global to the long-lived worker, so styling is applied per axes, not through rcParams
    (only the font preference is set globally).
Needs only matplotlib and numpy. Works headless; sets no backend.
"""
import re
import time
import matplotlib as mpl
import matplotlib.pyplot as plt
import matplotlib.patheffects as pe
from matplotlib.patches import Polygon, Rectangle
from matplotlib.collections import PathCollection
from matplotlib.text import Text, Annotation
from matplotlib.transforms import Bbox
from matplotlib.ticker import FuncFormatter
import numpy as np

# ---- palette (matches the app: #0f0f0f). Every accent is >= 7:1 on BG. ----
BG, PANEL, GRID, AXIS = "#0f0f0f", "#171717", "#232323", "#3a3a3a"
TEXT, MUTED, DIM = "#f5f5f5", "#a3a3a3", "#8a8a8a"
C = dict(blue="#6EA8FE", coral="#FF7B7B", teal="#3FE0C5", amber="#FFC857",
         violet="#B79CFF", pink="#F58AC4", lime="#A6E36B")
SERIES = [C[k] for k in ("blue", "coral", "teal", "amber", "violet", "pink", "lime")]
UP, DOWN, EST = C["teal"], C["coral"], C["amber"]      # good/up, bad/down, estimate/forecast

_FONTS = ["Inter", "SF Pro Display", "Helvetica Neue", "Segoe UI", "Arial"]
try:                                                    # font preference only; everything else is per-axes
    plt.rcParams["font.sans-serif"] = _FONTS + [f for f in plt.rcParams["font.sans-serif"] if f not in _FONTS]
except Exception:
    pass

# symbols many fonts lack render as empty boxes -> plain words
_SAFE = {"→": " to ", "←": " from ", "↑": "up ", "↓": "down ", "↗": "up ", "↘": "down "}


def safe(s):
    """Plain-words replacement for risky symbols, and literal dollar signs (two $ would start mathtext)."""
    s = str(s)
    for k, v in _SAFE.items():
        s = s.replace(k, v)
    s = re.sub(r"(?<![\w.])-(?=\d)", "\u2212", s)         # -40% -> true minus; leaves 2026-03 and well-known alone
    return s.replace("\\$", "$").replace("$", "\\$")


def contrast(fg, bg=None):
    """WCAG contrast ratio. Text >= 4.5, lines/marks >= 3."""
    def lum(c):
        r = [v / 12.92 if v <= .03928 else ((v + .055) / 1.055) ** 2.4 for v in mpl.colors.to_rgb(c)]
        return .2126 * r[0] + .7152 * r[1] + .0722 * r[2]
    a, b = sorted([lum(fg), lum(bg or BG)], reverse=True)
    return (a + .05) / (b + .05)


def _num(v):
    """Dates (datetime64 / datetime / Timestamp, arrays or pandas) -> matplotlib floats; numbers pass through."""
    a = np.asarray(v)
    if a.dtype.kind == "M":
        return mpl.dates.date2num(a)
    if a.dtype == object and a.size and hasattr(a.flat[0], "year"):
        return mpl.dates.date2num(list(a.ravel())).reshape(a.shape)
    return a.astype(float)


# ------------------------------------------------------------------ layout
def _renderer(fig):
    try:
        return fig.canvas.get_renderer()
    except Exception:
        return fig._get_renderer()


def _wrap(fig, text, size, weight, max_in):
    """Greedy word-wrap by MEASURED width (never splits words or hyphens)."""
    r, out = _renderer(fig), []
    probe = fig.text(0, 0, "", fontsize=size, fontweight=weight)
    for para in text.split("\n"):
        cur = ""
        for w in para.split(" "):
            trial = (cur + " " + w).strip()
            probe.set_text(trial)
            if cur and probe.get_window_extent(r).width / fig.dpi > max_in:
                out.append(cur); cur = w
            else:
                cur = trial
        out.append(cur)
    probe.remove()
    return "\n".join(out)


def _measure_header(fig, title, subtitle, source, panel_titles):
    W = fig.get_size_inches()[0]
    h = {"t": _wrap(fig, safe(title), 20, "semibold", W * 0.92)}
    y = 0.30 + (h["t"].count("\n") + 1) * 0.42
    h["sub"] = _wrap(fig, safe(subtitle), 12, "normal", W * 0.92) if subtitle else None
    h["sub_top"] = y + 0.04
    if h["sub"]:
        y = h["sub_top"] + (h["sub"].count("\n") + 1) * 0.21
    h["top_in"] = y + (0.62 if panel_titles else 0.40)
    h["src"] = _wrap(fig, safe(source), 10, "normal", W * 0.92) if source else None
    foot = 0.22 + (h["src"].count("\n") + 1) * 0.17 if source else 0.0
    h["bottom_in"] = max(foot, 0.2) + 0.62               # room for 2-line x tick labels
    return h


def _place_header(fig, h):
    W, H = fig.get_size_inches()
    fig.text(0.04, 1 - 0.30 / H, h["t"], fontsize=20, fontweight="semibold", color=TEXT, ha="left", va="top", linespacing=1.15)
    if h["sub"]:
        fig.text(0.04, 1 - h["sub_top"] / H, h["sub"], fontsize=12, color=MUTED, ha="left", va="top", linespacing=1.3)
    if h["src"]:
        fig.text(0.04, 0.22 / H, h["src"], fontsize=10, color=DIM, ha="left", va="bottom", linespacing=1.3)


def _style_axes(ax):
    """Per-axes styling (not rcParams): flat dark axes, faint horizontal grid, no spines but the baseline."""
    ax.set_facecolor(BG)
    for s in ("top", "right", "left"):
        ax.spines[s].set_visible(False)
    ax.spines["bottom"].set_color(AXIS)
    ax.grid(True, axis="y", color=GRID, linewidth=0.9, linestyle="-")
    ax.grid(False, axis="x")
    ax.set_axisbelow(True)
    ax.tick_params(axis="both", length=0, labelsize=12, labelcolor=MUTED, color=MUTED)
    ax.tick_params(axis="x", pad=9)
    ax.tick_params(axis="y", pad=8)


def _new_fig(figsize):
    fig = plt.figure(figsize=figsize, facecolor=BG)
    fig._bc_callouts = []
    fig.tight_layout = lambda *a, **k: _finalize(fig)    # the engine calls this after the block: use it as a hook
    return fig


def chart(title, subtitle=None, source=None, figsize=(10, 5.6), right_pad=0.04):
    """ONE chart that fills the canvas. title = the takeaway; subtitle = unit + encoding key; source optional.
    end_labels() shrinks the plot just enough for its labels. Returns fig, ax."""
    fig = _new_fig((figsize[0], 5))
    h = _measure_header(fig, title, subtitle, source, False)
    fig.set_size_inches(*figsize)
    _place_header(fig, h)
    H = figsize[1]
    ax = fig.add_axes([0.075, h["bottom_in"] / H, 1 - right_pad - 0.075, 1 - (h["top_in"] + h["bottom_in"]) / H])
    _style_axes(ax)
    return fig, ax


def panels(title, subtitle=None, source=None, heights=(2.8, 2.0), cols=1, width=10, right_pad=0.04, gap_in=0.95, wgap_in=0.7):
    """Panels sized in INCHES (one height per row): the figure grows instead of squeezing a panel. cols=2 puts
    panels side by side. Give each a panel_title(). Limits: <= 4 panels, each >= 2.0in tall and >= 3.6in wide;
    beyond that split into separate blocks. Returns fig, [axes] (row-major)."""
    rows = len(heights)
    fig = _new_fig((width, 5))
    h = _measure_header(fig, title, subtitle, source, True)
    H = h["top_in"] + h["bottom_in"] + sum(heights) + (rows - 1) * gap_in
    fig.set_size_inches(width, H)
    _place_header(fig, h)
    left, right = 0.075, 1 - right_pad
    avg_w = (width * (right - left) - (cols - 1) * wgap_in) / cols
    gs = fig.add_gridspec(rows, cols, left=left, right=right, top=1 - h["top_in"] / H, bottom=h["bottom_in"] / H,
                          height_ratios=heights, hspace=gap_in * rows / sum(heights), wspace=wgap_in / avg_w)
    axes = [fig.add_subplot(gs[r, c]) for r in range(rows) for c in range(cols)]
    for a in axes:
        _style_axes(a)
    return fig, axes


def panel_title(ax, text, color=None):
    """Heading ABOVE a panel (never inside the plot, so it cannot hit data or value labels)."""
    return ax.annotate(safe(text), xy=(0, 1), xycoords="axes fraction", xytext=(0, 12), textcoords="offset points",
                       ha="left", va="bottom", fontsize=13, fontweight="semibold", color=color or TEXT)


def fmt(ax, axis="y", template="{:.0f}"):
    """Tick format with a true minus and literal dollar signs: bc.fmt(ax, 'y', '$' + '{:.0f}') or '{:+.0f}%'."""
    f = FuncFormatter(lambda v, _: safe(template.format(v).replace("-", "−")))
    (ax.yaxis if axis == "y" else ax.xaxis).set_major_formatter(f)


def date_axis(ax):
    """Concise date ticks (Jan, Feb ... with the year once) for date x-values."""
    loc = mpl.dates.AutoDateLocator(minticks=4, maxticks=8)
    ax.xaxis.set_major_locator(loc)
    ax.xaxis.set_major_formatter(mpl.dates.ConciseDateFormatter(loc))


# ------------------------------------------------------------------ marks
def line(ax, x, y, color=None, lw=3.0, glow=True, dashed=False, **kw):
    """Round-capped line with a faint glow. dashed=True for estimates / gaps in the data."""
    color = color or C["blue"]
    fx = [pe.Stroke(linewidth=lw + 6, foreground=color, alpha=0.12), pe.Normal()] if glow and not dashed else None
    if dashed:
        kw.setdefault("ls", (0, (5, 4)))
        lw = min(lw, 2.4)
    return ax.plot(x, y, color=color, lw=lw, path_effects=fx, zorder=3, **kw)[0]


def fill(ax, x, y, color=None, top_alpha=0.22, base=None):
    """Soft vertical fade under a line. Keeps axis limits you already set; if you have not set them it fits the data."""
    color = color or C["blue"]
    x, y = _num(x), np.asarray(y, float)
    if ax.get_autoscalex_on():
        sx = (x.max() - x.min()) or 1
        ax.set_xlim(x.min() - .02 * sx, x.max() + .02 * sx)
    if ax.get_autoscaley_on():
        sy = (y.max() - y.min()) or 1
        ax.set_ylim(y.min() - .15 * sy, y.max() + .15 * sy)
    xl, yl = ax.get_xlim(), ax.get_ylim()
    base = yl[0] if base is None else base
    poly = Polygon(np.c_[np.r_[x[0], x, x[-1]], np.r_[base, y, base]], closed=True, fc="none", ec="none")
    ax.add_patch(poly)
    img = np.zeros((256, 1, 4)); img[..., :3] = mpl.colors.to_rgb(color)
    img[:, 0, 3] = np.linspace(top_alpha, 0, 256) ** 1.3 * (top_alpha ** -0.3)
    im = ax.imshow(img, extent=[x.min(), x.max(), base, y.max()], origin="upper", aspect="auto", zorder=1)
    im.set_clip_path(poly)
    ax.set_xlim(xl); ax.set_ylim(yl)


def dot(ax, x, y, color=None, hollow=False, s=80):
    """Marker: solid = reported, hollow ring = estimated."""
    color = color or C["blue"]
    ax.scatter([x], [y], s=s, zorder=5, facecolor=BG if hollow else color, edgecolor=color, linewidth=2.2)


def _cats(x):
    x = list(x)
    if x and all(isinstance(v, (int, float, np.integer, np.floating)) for v in x):
        return x, None
    return list(range(len(x))), [safe(v) for v in x]


def bars(ax, x, vals, colors=None, labels=None, hollow=None, width=0.58, fmt="{:,.1f}", hide_y=True, headroom=0.30):
    """Solid saturated vertical bars. x = category names (or numbers). The value is printed OUTSIDE each bar end
    (above, or below for negatives) and the y-range is padded so labels fit. hollow=[bool,...] draws estimates /
    forecasts with a dashed outline. fmt like '{:+.1f}%' or '$' + '{:.1f}'. Bars start at zero."""
    pos, names = _cats(x)
    vals = [float(v) for v in vals]
    colors = colors or [UP if v >= 0 else DOWN for v in vals]
    if isinstance(colors, str):
        colors = [colors] * len(vals)
    hollow = hollow or [False] * len(vals)
    labels = labels or [fmt.format(v).replace("-", "−") for v in vals]
    for xi, v, c, h in zip(pos, vals, colors, hollow):
        ax.bar([xi], [v], width=width, zorder=3, **(dict(fc=mpl.colors.to_rgba(c, .16), ec=c, lw=1.8, ls=(0, (4, 3))) if h
                                                   else dict(fc=c, ec="none", lw=0)))
    for xi, v, c, lab in zip(pos, vals, colors, labels):
        ax.annotate(safe(lab), (xi, v), xytext=(0, 7 if v >= 0 else -7), textcoords="offset points", ha="center",
                    va="bottom" if v >= 0 else "top", fontsize=13, fontweight="semibold", color=c, zorder=6)
    lo, hi = min(0, min(vals)), max(0, max(vals)); span = (hi - lo) or 1
    ax.set_ylim(lo - (headroom * span if lo < 0 else 0), hi + (headroom * span if hi > 0 else 0))
    z = ax.axhline(0, color=AXIS, lw=1.2, zorder=2); z.set_gid("ref")
    ax.set_xticks(pos)
    if names:
        ax.set_xticklabels(names, fontsize=11)
    ax.set_xlim(min(pos) - 0.7, max(pos) + 0.7)
    if hide_y:
        ax.set_yticks([]); ax.grid(False)
    ax.spines["bottom"].set_visible(False)


def barh(ax, names, vals, color=None, labels=None, width=0.62, fmt="{:,.1f}", headroom=0.18):
    """Horizontal bars, first name on top, value printed at each bar end. Sort the data first for rankings."""
    color = color or C["blue"]
    vals = [float(v) for v in vals]
    labels = labels or [fmt.format(v).replace("-", "−") for v in vals]
    pos = list(range(len(vals)))
    ax.barh(pos, vals, height=width, color=color, zorder=3, linewidth=0)
    for p, v, lab in zip(pos, vals, labels):
        ax.annotate(safe(lab), (v, p), xytext=(7 if v >= 0 else -7, 0), textcoords="offset points", ha="left" if v >= 0 else "right",
                    va="center", fontsize=12, fontweight="semibold", color=color, zorder=6)
    ax.set_yticks(pos); ax.set_yticklabels([safe(n) for n in names]); ax.invert_yaxis()
    lo, hi = min(0, min(vals)), max(0, max(vals)); span = (hi - lo) or 1
    ax.set_xlim(lo - (headroom * span if lo < 0 else 0), hi + (headroom * span if hi > 0 else 0))
    ax.set_xticks([]); ax.grid(False)
    ax.spines["bottom"].set_visible(False)
    z = ax.axvline(0, color=AXIS, lw=1.2, zorder=2); z.set_gid("ref")


# ------------------------------------------------------------------ placement engine
def _visible_ticklabels(ax):
    """Only tick labels that are really drawn (inside the view interval)."""
    out = []
    for axis in (ax.xaxis, ax.yaxis):
        lo, hi = sorted(axis.get_view_interval())
        for tk, loc in zip(axis.get_major_ticks(), axis.get_majorticklocs()):
            if lo - 1e-9 <= loc <= hi + 1e-9 and tk.label1.get_visible():
                out.append(tk.label1)
    return out


def _text_artists(fig):
    out = list(fig.texts)
    for ax in fig.axes:
        out += list(ax.texts) + _visible_ticklabels(ax) + [ax.title, ax.xaxis.label, ax.yaxis.label]
        if ax.get_legend():
            out += ax.get_legend().get_texts()
    return [t for t in out if t.get_visible() and t.get_text().strip()]


def _extent(t, r, pad_box=True):
    if isinstance(t, Annotation):
        t.update_positions(r)
    bb = Text.get_window_extent(t, r)
    p = t.get_bbox_patch()
    if p is not None and pad_box:
        pad = getattr(p.get_boxstyle(), "pad", 0.3) * t.get_fontsize() * t.figure.dpi / 72
        bb = Bbox.from_extents(bb.x0 - pad, bb.y0 - pad, bb.x1 + pad, bb.y1 + pad)
    return bb


def _data_obstacles(ax):
    """Display-space sample points of lines, boxes of bars and markers."""
    pts, boxes, r = [], [], _renderer(ax.figure)
    for ln in ax.lines:
        if ln.get_gid() == "ref" or not ln.get_visible() or ln.get_alpha() == 0:
            continue
        xy = np.ma.filled(np.asarray(ln.get_xydata(), dtype=float), np.nan)
        if len(xy) < 2:
            continue
        d = ln.get_transform().transform(xy)
        for a, b in zip(d[:-1], d[1:]):
            if np.isnan(a).any() or np.isnan(b).any():
                continue
            n = max(int(np.hypot(*(b - a)) / 3), 1)
            pts.append(a + (b - a) * np.linspace(0, 1, n + 1)[:, None])
    for c in ax.collections:
        if isinstance(c, PathCollection):
            rad = np.sqrt(np.max(c.get_sizes()) if len(c.get_sizes()) else 50) / 2 * ax.figure.dpi / 72 + 3
            for o in ax.transData.transform(c.get_offsets()):
                boxes.append(Bbox.from_extents(o[0] - rad, o[1] - rad, o[0] + rad, o[1] + rad))
    for p in ax.patches:
        if isinstance(p, Rectangle) and p.get_gid() != "ref" and p.get_width() and p.get_height():
            boxes.append(p.get_window_extent(r))
    return (np.vstack(pts) if pts else np.empty((0, 2))), boxes


def _ov(a, b, pad=0):
    return a.x0 - pad < b.x1 and b.x0 - pad < a.x1 and a.y0 - pad < b.y1 and b.y0 - pad < a.y1


def _snapshot(ax, art):
    """Everything a label must avoid, computed once: other text boxes, line samples, marker/bar boxes."""
    fig = ax.figure; r = _renderer(fig)
    texts = [_extent(t, r) for t in _text_artists(fig) if t is not art]
    pts, boxes = _data_obstacles(ax)
    return texts, pts, boxes


def _blocked(bb, snap, fig, pad=3):
    fb = fig.bbox
    if bb.x0 < fb.x0 + 2 or bb.x1 > fb.x1 - 2 or bb.y0 < fb.y0 + 2 or bb.y1 > fb.y1 - 2:
        return True
    texts, pts, boxes = snap
    if any(_ov(bb, t, pad) for t in texts) or any(_ov(bb, b, pad) for b in boxes):
        return True
    return bool(len(pts) and np.any((pts[:, 0] > bb.x0 - pad) & (pts[:, 0] < bb.x1 + pad) & (pts[:, 1] > bb.y0 - pad) & (pts[:, 1] < bb.y1 + pad)))


def _leader_hits_line(ann, ax, bb, snap):
    """True if the straight leader from the anchor to the pill passes within 5px of a data line (ignoring the last 14px at the anchor)."""
    pts = snap[1]
    if not len(pts):
        return False
    a = np.asarray(ann.xy if isinstance(ann.xy[0], (int, float, np.floating, np.integer)) else (0, 0), dtype=float)
    ax_pt = np.asarray(ann.axes.transData.transform(_anchor(ann)), dtype=float)
    tgt = np.array([min(max(ax_pt[0], bb.x0), bb.x1), min(max(ax_pt[1], bb.y0), bb.y1)])
    d = np.hypot(*(tgt - ax_pt))
    if d < 20:
        return False
    for f in np.linspace(14 / d, 1, 18):
        p = ax_pt + (tgt - ax_pt) * f
        if np.min(np.hypot(pts[:, 0] - p[0], pts[:, 1] - p[1])) < 5:
            return True
    return False


def _anchor(ann):
    x, y = ann.xy
    return (float(_num([x])[0]), float(y))


def _place(ann, o, ha, h=None):
    ann.xyann = o
    ann.set_ha(h or ha or ("left" if o[0] > 8 else "right" if o[0] < -8 else "center"))
    ann.set_va("bottom" if o[1] >= 0 else "top")


def _autoplace(ann, ax, offset, ha, budget=1.5):
    """Nearest clear spot: grid of offsets x alignments, closest to the requested offset first."""
    try:
        t0 = time.monotonic()
        ax.figure.canvas.draw()                              # tick labels get their text on first draw
        r, snap = _renderer(ax.figure), _snapshot(ax, ann)
        dx0, dy0 = offset
        cands = sorted(((np.hypot(dx - dx0, dy - dy0) + (0 if h == "natural" else 8), dx, dy, h)
                        for dx in range(-330, 331, 15) for dy in range(-190, 191, 12) if abs(dy) >= 20
                        for h in ("natural", "center", "left", "right")))[:2500]
        for i, (_, dx, dy, h) in enumerate(cands):
            _place(ann, (dx, dy), ha, None if h == "natural" else h)
            bb = _extent(ann, r)
            if not _blocked(bb, snap, ax.figure) and not _leader_hits_line(ann, ax, bb, snap):
                return True
            if i % 50 == 0 and time.monotonic() - t0 > budget:
                break
    except Exception:
        pass
    _place(ann, offset, ha)                                  # nothing fits (or search failed): keep the request
    return False


def callout(ax, xy, text, offset=(0, 30), color=None, ha=None, size=12):
    """Pill label + short leader, placed at the nearest spot that touches no text, line, marker or bar.
    Keep text to 1-2 short lines. Draw data, end labels and bars first, callouts last."""
    color = color or TEXT
    ann = ax.annotate(safe(text), xy=xy, xytext=offset, textcoords="offset points", fontsize=size, color=color,
                      fontweight="medium", zorder=7, linespacing=1.25, annotation_clip=False, multialignment="left",
                      bbox=dict(boxstyle="round,pad=0.45,rounding_size=0.7", fc=PANEL, ec=color, lw=1.0),
                      arrowprops=dict(arrowstyle="-", color=color, lw=1.0, shrinkA=0, shrinkB=8))
    _place(ann, offset, ha)
    _autoplace(ann, ax, offset, ha)
    ax.figure._bc_callouts.append((ann, ax, offset, ha))
    return ann


def note(ax, text, color=None, size=11.5):
    """Free text in the first empty corner of the axes."""
    color = color or MUTED
    ax.figure.canvas.draw()
    r = _renderer(ax.figure)
    t = ax.text(0.99, 0.96, safe(text), transform=ax.transAxes, ha="right", va="top", fontsize=size, color=color, zorder=6, linespacing=1.3)
    try:
        snap = _snapshot(ax, t)
        for x, y, ha, va in [(0.99, 0.96, "right", "top"), (0.01, 0.96, "left", "top"), (0.99, 0.04, "right", "bottom"), (0.01, 0.04, "left", "bottom")]:
            t.set_position((x, y)); t.set_ha(ha); t.set_va(va)
            if not _blocked(_extent(t, r), snap, ax.figure):
                break
    except Exception:
        pass
    return t


def end_labels(ax, items, pad=12, min_gap_px=24, size=12):
    """Direct labels at line ends instead of a legend. items = [(x, y, text, color)]. Pushes labels apart vertically and
    shrinks the plot just enough that they fit (no wasted right margin). Single series: skip it, name it in the subtitle."""
    pts = sorted(((ax.transData.transform((float(_num([x])[0]), y))[1], x, y, t, c) for x, y, t, c in items), key=lambda p: p[0])
    ys = [p[0] for p in pts]
    for i in range(1, len(ys)):
        ys[i] = max(ys[i], ys[i - 1] + min_gap_px)
    shift = np.mean([p[0] for p in pts]) - np.mean(ys)
    anns = []
    for (_, x, y, t, c), yy in zip(pts, ys):
        yd = ax.transData.inverted().transform((0, yy + shift))[1]
        anns.append(ax.annotate(safe(t), xy=(x, yd), xytext=(pad, 0), textcoords="offset points", ha="left", va="center",
                                fontsize=size, color=c, fontweight="semibold", annotation_clip=False, linespacing=1.25))
    try:
        fig = ax.figure
        fig.canvas.draw(); r = _renderer(fig)
        over = max(_extent(a, r).x1 for a in anns) - (fig.bbox.x1 - 0.03 * fig.bbox.width)
        if over > 0:                                          # shrink every axes that shares this right edge
            old = ax.get_position().x1
            for a2 in fig.axes:
                p = a2.get_position()
                if abs(p.x1 - old) < 1e-6:
                    a2.set_position([p.x0, p.y0, p.width - over / fig.bbox.width, p.height])
    except Exception:
        pass


# ------------------------------------------------------------------ finalize + diagnostics
def _finalize(fig):
    """Runs when the engine calls fig.tight_layout() after the block: re-place any callout that a later element now covers."""
    try:
        fig.canvas.draw()
        r = _renderer(fig)
        for ann, ax, offset, ha in list(getattr(fig, "_bc_callouts", [])):
            if _blocked(_extent(ann, r), _snapshot(ax, ann), fig):
                _autoplace(ann, ax, offset, ha, budget=1.0)
                fig.canvas.draw()
    except Exception:
        pass


def check(fig, pad=3):
    """Diagnostics only (tests / debugging): text overlapping text, text on a line/marker/bar, text off the canvas."""
    fig.canvas.draw()
    r, bad, fb = _renderer(fig), [], fig.bbox
    boxes = [(t, _extent(t, r)) for t in _text_artists(fig)]
    name = lambda t: repr(t.get_text().replace("\n", " ")[:32])
    for i, (a, ba) in enumerate(boxes):
        if ba.x0 < fb.x0 or ba.x1 > fb.x1 or ba.y0 < fb.y0 or ba.y1 > fb.y1:
            bad.append("off-canvas: " + name(a))
        for b, bb in boxes[i + 1:]:
            if _ov(ba, bb, pad):
                bad.append("text overlap: %s <-> %s" % (name(a), name(b)))
    for ax in fig.axes:
        pts, dboxes = _data_obstacles(ax)
        for t, bb in boxes:
            if t not in ax.texts:
                continue
            if len(pts) and np.any((pts[:, 0] > bb.x0) & (pts[:, 0] < bb.x1) & (pts[:, 1] > bb.y0) & (pts[:, 1] < bb.y1)):
                bad.append("text on line: " + name(t))
            elif any(_ov(bb, d) for d in dboxes):
                bad.append("text on marker/bar: " + name(t))
    return list(dict.fromkeys(bad))
