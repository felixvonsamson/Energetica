"""PROTOTYPE (#1619), throwaway. Draws the desk's wood texture as an SVG file.

Run it from the repo root:

    uv run --no-project --with numpy --with scipy --with contourpy python \
        frontend/apps/workshop/src/components/desk-prototype/wood/generate_wood.py

The grain is a height field, like the growth rings of a tree cut at a flat angle: it rises steadily
across the wood, pushed around by smooth noise that is stretched along it, with a bump at each knot.
The broad bands are the parts of that field between some heights. Each thin line follows one height,
and its width comes and goes along the way, so that it starts and ends in a point.

Each fill is a CSS variable (`--wood-base`, `--wood-1` and so on), so the page chooses the colours.
The value after the comma is what a viewer without those variables shows.
"""

# Throwaway, so without type annotations.
# ruff: noqa: ANN001, ANN201

from pathlib import Path

import contourpy
import numpy as np
from scipy.ndimage import gaussian_filter, gaussian_filter1d

HERE = Path(__file__).parent
STEP = 2  # px between two samples of the field


def noise(rng, shape, along, across):
    """Smooth noise with a standard deviation of 1. `along` and `across` are its grain size in px."""
    pad = (int(3 * across / STEP) + 1, int(3 * along / STEP) + 1)
    raw = rng.standard_normal((shape[0] + 2 * pad[0], shape[1] + 2 * pad[1]))
    smooth = gaussian_filter(raw, (across / STEP, along / STEP))
    smooth = smooth[pad[0] : pad[0] + shape[0], pad[1] : pad[1] + shape[1]]
    return (smooth - smooth.mean()) / smooth.std()


def simplify(points, tolerance):
    """Douglas-Peucker: drops the points that lie within `tolerance` of a straight line."""
    keep = np.zeros(len(points), bool)
    keep[0] = keep[-1] = True
    # A closed outline starts where it ends, so split it at its farthest point.
    far = int(np.argmax(np.hypot(*(points - points[0]).T)))
    keep[far] = True
    stack = [(0, far), (far, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        line = points[b] - points[a]
        offset = points[a + 1 : b] - points[a]
        distance = np.abs(line[0] * offset[:, 1] - line[1] * offset[:, 0]) / (np.hypot(*line) + 1e-9)
        i = int(np.argmax(distance))
        if distance[i] > tolerance:
            keep[a + 1 + i] = True
            stack += [(a, a + 1 + i), (a + 1 + i, b)]
    return points[keep]


def numbers(*values):
    """Numbers as SVG wants them, in as few characters as possible."""
    text = ""
    for value in values:
        one = f"{value:g}".replace("0.", ".", 1) if abs(value) < 1 else f"{value:g}"
        text += one if not text or one.startswith("-") else f" {one}"
    return text


def outline(points):
    """A smooth closed curve: the points steer it, and it passes through the middles between them."""
    ring = points[:-1]
    middles = (ring + np.roll(ring, -1, axis=0)) / 2
    at = np.round(middles[-1], 1)
    parts = [f"M{numbers(*at)}q"]
    # Each step is relative to the rounded position before it, so rounding errors do not add up.
    for control, end in zip(ring, middles):
        step = np.round(np.concatenate([control - at, end - at]), 1) + 0.0
        parts.append((" " if len(parts) > 1 and step[0] >= 0 else "") + numbers(*step))
        at = np.round(at + step[2:], 1)
    return "".join(parts) + "z"


def shapes(field, tolerance, smallest):
    """The path of everything above 0 in `field`, without specks under `smallest` square px."""
    # A border below 0 closes the shapes that run off the edge.
    field = np.pad(field, 1, constant_values=-1.0)
    lines = contourpy.contour_generator(z=field).lines(0.0)
    paths = []
    for line in lines:
        points = (line - 1) * STEP
        x, y = points[:, 0], points[:, 1]
        area = abs(np.dot(x[:-1], y[1:]) - np.dot(x[1:], y[:-1])) / 2
        if area < smallest or len(points) < 8:
            continue
        points = simplify(points, tolerance)
        if len(points) >= 4:
            paths.append(outline(points))
    return "".join(paths)


def grid(length, breadth):
    return np.meshgrid(np.arange(-20, length + 20, STEP), np.arange(-20, breadth + 20, STEP))


def knots(x, y, spots):
    """Bumps the grain bends around: (x, y, length, breadth, height) each."""
    total = np.zeros_like(x, float)
    for kx, ky, length, breadth, height in spots:
        total += height * np.exp(-(((x - kx) / length) ** 2) - ((y - ky) / breadth) ** 2)
    return total


def write(name, width, height, layers):
    body = "\n".join(
        f'<path fill="var({variable}, {fallback})" fill-rule="evenodd" d="{path}"/>'
        for variable, fallback, path in layers
        if path
    )
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
        f'preserveAspectRatio="xMidYMid slice">\n'
        f'<rect width="{width}" height="{height}" fill="var(--wood-base, #d8c594)"/>\n'
        # The field starts 20 px outside the picture, so its cut edges do not show.
        f'<g transform="translate(-20 -20)">\n{body}\n</g>\n</svg>\n'
    )
    (HERE / name).write_text(svg)
    print(name, f"{len(svg) / 1024:.0f} KB")


def rings(rng, depth, size):
    """Uneven bands: noise that depends only on the depth, so that every band follows the grain."""
    low = depth.min()
    line = gaussian_filter1d(rng.standard_normal(int(depth.max() - low) + 200), size)
    return np.interp(depth - low, np.arange(len(line)), (line - line.mean()) / line.std())


def strokes(rng, depth, levels, width, share):
    """
    One tapering line along each height in `levels`. `width` is the thickest a line gets, in px, and
    `share` is about how much of each line shows.
    """
    paths = []
    generator = contourpy.contour_generator(z=depth)
    for level in levels:
        own_width = width * rng.uniform(0.55, 1)
        for line in generator.lines(level):
            points = line * STEP
            along = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(points, axis=0).T))])
            if along[-1] < 120:
                continue
            count = int(along[-1] / 6)
            at = np.linspace(0, along[-1], count)
            points = np.stack([np.interp(at, along, points[:, axis]) for axis in (0, 1)], axis=1)
            points = gaussian_filter1d(points, 3, axis=0, mode="nearest")
            # Slow noise along the line. Where it is below 0, the line does not show.
            wave = gaussian_filter1d(rng.standard_normal(count + 400), 26)[200:-200]
            wave = wave / (0.0001 + 1 / np.sqrt(2 * np.sqrt(np.pi) * 26)) + (share - 0.5) * 2.6
            half = own_width / 2 * np.tanh(np.clip(wave, 0, None) * 0.9)
            # A ring that closes on itself has no ends in the middle of the wood.
            shows = np.flatnonzero(np.diff(np.concatenate([[0], half > 0, [0]]).astype(int)))
            tangent = np.gradient(points, axis=0)
            normal = np.stack([-tangent[:, 1], tangent[:, 0]], axis=1)
            normal /= np.hypot(*normal.T)[:, None] + 1e-9
            for start, end in zip(shows[::2], shows[1::2]):
                if end - start < 14:
                    continue
                # Few points are enough, since the outline is a curve.
                keep = np.unique(np.linspace(start, end - 1, max(5, (end - start) // 8)).astype(int))
                side = normal[keep] * half[keep][:, None]
                ring = np.concatenate([points[keep] + side, (points[keep] - side)[::-1]])
                paths.append(outline(np.concatenate([ring, ring[:1]])))
    return "".join(paths)


def uneven(rng, start, end, gap):
    """Heights with uneven gaps: lines come close together in some places and far apart in others."""
    levels = [start]
    pace = 0.0
    while levels[-1] < end:
        pace = 0.8 * pace + rng.normal(0, 0.42)
        levels.append(levels[-1] + max(3.5, gap * np.exp(pace)))
    return levels


def flowing():
    """Horizontal grain in four tones."""
    width, height = 1600, 1000
    rng = np.random.default_rng(SEED)
    x, y = grid(width, height)
    shape = x.shape
    # Gentle enough that the field keeps rising, except at the knots: folds elsewhere look like hooks.
    bend = 30 * noise(rng, shape, 360, 95) + 4 * noise(rng, shape, 130, 30)
    bend += knots(
        x,
        y,
        [
            (300, 210, 260, 46, 74),
            (1290, 330, 300, 50, -80),
            (640, 610, 330, 48, 78),
            (1230, 850, 280, 44, 70),
        ],
    )
    depth = y + bend
    low, high = depth.min(), depth.max()
    broad = rings(rng, depth, 17) + 0.35 * noise(rng, shape, 420, 50)
    middle = rings(rng, depth, 8) + 0.4 * noise(rng, shape, 340, 36)
    pale = rings(rng, depth, 7) + 0.4 * noise(rng, shape, 300, 30)
    write(
        "wood-flowing.svg",
        width,
        height,
        [
            ("--wood-1", "#d0ba85", shapes(broad - 0.2, 0.5, 900)),
            ("--wood-light", "#e0d0a4", shapes(pale - 1.15, 0.4, 500)),
            ("--wood-2", "#c8b079", shapes(middle - 1.05, 0.45, 500)),
            ("--wood-2", "#c8b079", strokes(rng, depth, uneven(rng, low, high, 9), 2.2, 0.55)),
            ("--wood-3", "#b0955a", strokes(rng, depth, uneven(rng, low, high, 21), 2.6, 0.42)),
        ],
    )


SEED = 8
flowing()
