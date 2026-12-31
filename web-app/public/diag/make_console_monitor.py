#!/usr/bin/env python3
"""
XJ Scan console monitor - parametric panel generator.

Takes the Thingiverse 7311588 blank lower-console tray panel
(Jeep_XJ_Center_Console_Blank.stl, by tommysalami69, CC BY-SA) and turns it into
the front panel for the standalone SBEC monitor:

  xj_console_monitor_panel.stl        blank + 57 x 30 mm OLED window (left of centre)
                                      + shallow rear pocket that locates the OLED PCB
                                      + 4 optional OLED mounting holes
                                      + 7.5 mm EC11 encoder bushing hole (right side)
  xj_console_monitor_wedge_bezel.stl  separate 10 degree tilt bezel / frame that glues
                                      on top of the pad around the window, with a lip
                                      that drops into the window to line it up.

Coordinates are the Blank STL's own: X = left/right across the console (panel
centre X = +0.9), Y = front/back (raised pad Y -111.2 .. -55.1, pad centre
Y = -83.2), Z = up from the flat underside (Z 0), pad top at Z 4.

Everything you might need to change once the parts arrive is in the PARAMETERS
block below. Then run:

  python3 make_console_monitor.py
  python3 make_console_monitor.py --pcb 61.5 39.5 --no-mount-holes   (e.g. Waveshare board)

Needs: trimesh, manifold3d, numpy, rtree  (pip install trimesh manifold3d numpy rtree)
"""

import argparse
import math
import os
import sys

import numpy as np
import trimesh

# =============================================================================
# PARAMETERS (millimetres)
# =============================================================================

HERE = os.path.dirname(os.path.abspath(__file__))
SOURCE_STL = os.path.join(HERE, "Jeep_XJ_Center_Console_Blank.stl")
OUT_DIR = HERE

# --- Reference geometry of the blank (measured; do not change unless the source changes)
PAD_CENTER_X = 0.9          # centre of the 180 mm plate
PAD_CENTER_Y = -83.2        # centre of the raised pad (Y -111.2 .. -55.1)
PAD_TOP_Z = 4.0             # top of the raised pad
PANEL_BOTTOM_Z = 0.0        # flat underside
USABLE_W = 145.0            # clean flat rectangle on the pad
USABLE_H = 54.5

# --- 2.42" SSD1309 OLED
WINDOW_W = 57.0             # viewing window, across (viewing area of the 72x43 board is 57.0 x 29.5)
WINDOW_H = 30.0             # viewing window, up/down
WINDOW_OFFSET_X = -13.0     # window centre relative to pad centre; negative = left of centre
WINDOW_OFFSET_Y = 0.0
OLED_PCB_W = 72.0           # PCB outline: 72 x 43 for the common 7-pin 2.42" SSD1309 board
OLED_PCB_H = 43.0           # (Waveshare 2.42" is 61.5 x 39.5)
PCB_CLEARANCE = 0.6         # extra size of the rear pocket around the PCB
REAR_POCKET_DEPTH = 1.0     # pocket cut into the back (Z 0 side); 0 disables it. 4 mm pad - 1 mm = 3 mm left
PCB_OFFSET_X = 0.0          # PCB centre relative to the window centre (some boards have the glass off-centre)
PCB_OFFSET_Y = 0.0

# OLED mounting holes (the 72 x 43 board has four corner holes). Measure yours:
# distance between hole centres, left-to-right and top-to-bottom.
MOUNT_HOLES = True
MOUNT_PITCH_X = 66.0        # ASSUMED: 3 mm in from each PCB edge. Measure the real board.
MOUNT_PITCH_Y = 37.0        # ASSUMED: 3 mm in from each PCB edge. Measure the real board.
MOUNT_HOLE_D = 2.4          # M2 clearance (2.2 for a snug M2, 2.6-2.8 for M2.5)

# --- EC11 rotary encoder with push switch
ENCODER_HOLE_D = 7.5        # EC11 threaded bushing is M7 x 0.75
ENCODER_GAP = 18.0          # gap from the OLED PCB right edge to the encoder hole centre (16-20)
ENCODER_OFFSET_Y = 0.0      # encoder centre relative to pad centre, up/down

# --- 10 degree tilt bezel
BEZEL_W = 75.0              # outer footprint across
BEZEL_H = 47.0              # outer footprint front-to-back (the direction of the slope)
BEZEL_ANGLE_DEG = 10.0
BEZEL_FRONT_T = 1.6         # thickness at the thin (front) edge
BEZEL_LIP = False           # off: a lip smaller than the window cannot join the frame (it prints as a loose ring)
BEZEL_LIP_DEPTH = 1.5       # how far the lip goes into the window (panel is 3 mm thick there if pocketed)
BEZEL_LIP_CLEARANCE = 0.3   # lip is this much smaller than the window, per side
BEZEL_WINDOW_W = WINDOW_W
BEZEL_WINDOW_H = WINDOW_H

CUT_MARGIN = 1.0            # how far cutters stick out past the surfaces
CIRCLE_SEGMENTS = 96


# =============================================================================
# helpers
# =============================================================================

def box(x0, x1, y0, y1, z0, z1):
    b = trimesh.creation.box(extents=(x1 - x0, y1 - y0, z1 - z0))
    b.apply_translation(((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))
    return b


def cylinder_z(cx, cy, d, z0, z1):
    c = trimesh.creation.cylinder(radius=d / 2, height=z1 - z0, sections=CIRCLE_SEGMENTS)
    c.apply_translation((cx, cy, (z0 + z1) / 2))
    return c


def difference(a, cutters):
    return trimesh.boolean.difference([a] + list(cutters), engine="manifold")


def union(parts):
    return trimesh.boolean.union(list(parts), engine="manifold")


def rect(cx, cy, w, h):
    return cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2


def top_height_grid(mesh, xs, ys):
    """Highest surface Z under each (x, y), nan where nothing."""
    X, Y = np.meshgrid(xs, ys)
    orig = np.c_[X.ravel(), Y.ravel(), np.full(X.size, 40.0)]
    dirs = np.tile([0.0, 0.0, -1.0], (X.size, 1))
    loc, idx, _ = mesh.ray.intersects_location(orig, dirs, multiple_hits=True)
    H = np.full(X.size, np.nan)
    for p, i in zip(loc, idx):
        H[i] = p[2] if np.isnan(H[i]) else max(H[i], p[2])
    return H.reshape(X.shape)


# =============================================================================
# panel
# =============================================================================

def layout():
    wx = PAD_CENTER_X + WINDOW_OFFSET_X
    wy = PAD_CENTER_Y + WINDOW_OFFSET_Y
    px = wx + PCB_OFFSET_X
    py = wy + PCB_OFFSET_Y
    ex = px + OLED_PCB_W / 2 + ENCODER_GAP
    ey = PAD_CENTER_Y + ENCODER_OFFSET_Y
    return dict(wx=wx, wy=wy, px=px, py=py, ex=ex, ey=ey)


def check_layout(L):
    ux0, ux1, uy0, uy1 = rect(PAD_CENTER_X, PAD_CENTER_Y, USABLE_W, USABLE_H)
    items = {
        "OLED window": rect(L["wx"], L["wy"], WINDOW_W, WINDOW_H),
        "OLED PCB": rect(L["px"], L["py"], OLED_PCB_W, OLED_PCB_H),
        "rear pocket": rect(L["px"], L["py"], OLED_PCB_W + 2 * PCB_CLEARANCE, OLED_PCB_H + 2 * PCB_CLEARANCE),
        "encoder hole": rect(L["ex"], L["ey"], ENCODER_HOLE_D, ENCODER_HOLE_D),
        "encoder body (12 mm)": rect(L["ex"], L["ey"], 12.5, 12.5),
        "bezel footprint": rect(L["wx"], L["wy"], BEZEL_W, BEZEL_H),
    }
    problems = []
    for name, (x0, x1, y0, y1) in items.items():
        inside = x0 >= ux0 and x1 <= ux1 and y0 >= uy0 and y1 <= uy1
        print(f"  {name:22s} X {x0:7.2f}..{x1:7.2f}  Y {y0:7.2f}..{y1:7.2f}  "
              f"{'inside' if inside else 'OUTSIDE'} the usable {USABLE_W} x {USABLE_H} flat rectangle")
        if not inside:
            problems.append(name)
    # mounting holes must not break into the window or the pocket edge
    if MOUNT_HOLES:
        for sx in (-1, 1):
            for sy in (-1, 1):
                hx = L["px"] + sx * MOUNT_PITCH_X / 2
                hy = L["py"] + sy * MOUNT_PITCH_Y / 2
                r = MOUNT_HOLE_D / 2
                in_window = (abs(hx - L["wx"]) < WINDOW_W / 2 + r) and (abs(hy - L["wy"]) < WINDOW_H / 2 + r)
                if in_window:
                    problems.append("mounting hole overlaps the window")
    if problems:
        print("  WARNING:", "; ".join(problems))
    return problems


def build_panel(src):
    L = layout()
    cutters = []
    # viewing window straight through
    x0, x1, y0, y1 = rect(L["wx"], L["wy"], WINDOW_W, WINDOW_H)
    cutters.append(box(x0, x1, y0, y1, PANEL_BOTTOM_Z - CUT_MARGIN, PAD_TOP_Z + CUT_MARGIN))
    # shallow rear pocket for the OLED PCB
    if REAR_POCKET_DEPTH > 0:
        x0, x1, y0, y1 = rect(L["px"], L["py"], OLED_PCB_W + 2 * PCB_CLEARANCE, OLED_PCB_H + 2 * PCB_CLEARANCE)
        cutters.append(box(x0, x1, y0, y1, PANEL_BOTTOM_Z - CUT_MARGIN, PANEL_BOTTOM_Z + REAR_POCKET_DEPTH))
    # OLED mounting holes
    if MOUNT_HOLES:
        for sx in (-1, 1):
            for sy in (-1, 1):
                cutters.append(cylinder_z(L["px"] + sx * MOUNT_PITCH_X / 2, L["py"] + sy * MOUNT_PITCH_Y / 2,
                                          MOUNT_HOLE_D, PANEL_BOTTOM_Z - CUT_MARGIN, PAD_TOP_Z + CUT_MARGIN))
    # encoder bushing hole
    cutters.append(cylinder_z(L["ex"], L["ey"], ENCODER_HOLE_D, PANEL_BOTTOM_Z - CUT_MARGIN, PAD_TOP_Z + CUT_MARGIN))
    return difference(src, cutters)


# =============================================================================
# wedge bezel
# =============================================================================

def build_bezel():
    """Bottom flat (Z 0), thin edge at local Y 0 (front), thick edge at local Y = BEZEL_H (rear)."""
    ang = math.radians(BEZEL_ANGLE_DEG)
    rear_t = BEZEL_FRONT_T + BEZEL_H * math.tan(ang)
    W, H = BEZEL_W, BEZEL_H
    # cross-section in Y/Z, extruded along X
    section = [(0, 0), (H, 0), (H, rear_t), (0, BEZEL_FRONT_T)]
    verts = []
    for x in (0.0, W):
        for (y, z) in section:
            verts.append((x, y, z))
    faces = [
        (0, 2, 1), (0, 3, 2),          # x = 0 end
        (4, 5, 6), (4, 6, 7),          # x = W end
        (0, 1, 5), (0, 5, 4),          # bottom
        (3, 7, 6), (3, 6, 2),          # sloped top
        (0, 4, 7), (0, 7, 3),          # front (thin) face
        (1, 2, 6), (1, 6, 5),          # rear (thick) face
    ]
    wedge = trimesh.Trimesh(vertices=np.array(verts), faces=np.array(faces), process=True)
    if wedge.volume < 0: wedge.invert()
    cx, cy = W / 2, H / 2
    x0, x1, y0, y1 = rect(cx, cy, BEZEL_WINDOW_W, BEZEL_WINDOW_H)
    wedge = difference(wedge, [box(x0, x1, y0, y1, -CUT_MARGIN - BEZEL_LIP_DEPTH, rear_t + BEZEL_H + CUT_MARGIN)])
    if BEZEL_LIP:
        lw = BEZEL_WINDOW_W - 2 * BEZEL_LIP_CLEARANCE
        lh = BEZEL_WINDOW_H - 2 * BEZEL_LIP_CLEARANCE
        wall = 1.6
        ox0, ox1, oy0, oy1 = rect(cx, cy, lw, lh)
        ix0, ix1, iy0, iy1 = rect(cx, cy, lw - 2 * wall, lh - 2 * wall)
        outer = box(ox0, ox1, oy0, oy1, -BEZEL_LIP_DEPTH, 0.2)
        inner = box(ix0, ix1, iy0, iy1, -BEZEL_LIP_DEPTH - CUT_MARGIN, 0.2 + CUT_MARGIN)
        lip = difference(outer, [inner])
        wedge = union([wedge, lip])
    return wedge, rear_t


def place_bezel_on_panel(bezel, L):
    """Put the bezel on the pad, centred on the window, lip down into the window."""
    b = bezel.copy()
    b.apply_translation((L["wx"] - BEZEL_W / 2, L["wy"] - BEZEL_H / 2, PAD_TOP_Z))
    return b


# =============================================================================
# checks
# =============================================================================

def report(name, mesh):
    ext = mesh.extents
    parts = mesh.split(only_watertight=False)
    info = dict(
        name=name,
        triangles=int(len(mesh.faces)),
        bbox_min=[round(float(v), 2) for v in mesh.bounds[0]],
        bbox_max=[round(float(v), 2) for v in mesh.bounds[1]],
        size=[round(float(v), 2) for v in ext],
        watertight=bool(mesh.is_watertight),
        winding_consistent=bool(mesh.is_winding_consistent),
        volume_mm3=round(float(mesh.volume), 1),
        bodies=int(len(parts)),
        euler=int(mesh.euler_number),
    )
    try:
        import manifold3d  # noqa: F401
        mm = trimesh.boolean.boolean_manifold([mesh], "union")
        info["manifold_ok"] = bool(mm.is_watertight and mm.volume > 0)
    except Exception as e:  # pragma: no cover
        info["manifold_ok"] = f"check failed: {e}"
    print(f"{name}: {info}")
    return info


def main():
    global OLED_PCB_W, OLED_PCB_H, MOUNT_HOLES, MOUNT_PITCH_X, MOUNT_PITCH_Y, SOURCE_STL, OUT_DIR
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", default=SOURCE_STL)
    ap.add_argument("--out", default=OUT_DIR)
    ap.add_argument("--pcb", nargs=2, type=float, metavar=("W", "H"), help="OLED PCB outline, mm")
    ap.add_argument("--mount-pitch", nargs=2, type=float, metavar=("X", "Y"), help="OLED mounting hole pitch, mm")
    ap.add_argument("--no-mount-holes", action="store_true")
    a = ap.parse_args()
    if a.pcb:
        OLED_PCB_W, OLED_PCB_H = a.pcb
    if a.mount_pitch:
        MOUNT_PITCH_X, MOUNT_PITCH_Y = a.mount_pitch
    if a.no_mount_holes:
        MOUNT_HOLES = False

    src_path = a.source
    if not os.path.exists(src_path):
        alt = os.path.join(HERE, "source", "Jeep_XJ_Center_Console_Blank.stl")
        if os.path.exists(alt):
            src_path = alt
        else:
            sys.exit(f"Source STL not found: {a.source}")
    src = trimesh.load(src_path, force="mesh")
    print(f"source: {src_path}  triangles {len(src.faces)}  watertight {src.is_watertight}")

    L = layout()
    print("layout (STL coordinates):")
    check_layout(L)

    panel = build_panel(src)
    bezel, rear_t = build_bezel()
    os.makedirs(a.out, exist_ok=True)
    p_panel = os.path.join(a.out, "xj_console_monitor_panel.stl")
    p_bezel = os.path.join(a.out, "xj_console_monitor_wedge_bezel.stl")
    panel.export(p_panel)
    bezel.export(p_bezel)
    print(f"bezel rear edge height: {rear_t:.2f} mm (front {BEZEL_FRONT_T} mm, {BEZEL_ANGLE_DEG} deg)")

    report("xj_console_monitor_panel.stl", trimesh.load(p_panel, force="mesh"))
    report("xj_console_monitor_wedge_bezel.stl", trimesh.load(p_bezel, force="mesh"))

    # sanity: the cuts went where they should
    panel2 = trimesh.load(p_panel, force="mesh")
    step = 0.25
    xs = np.arange(-89, 91, step)
    ys = np.arange(-123, -44, step)
    H = top_height_grid(panel2, xs, ys)
    open_cells = np.isnan(H) | (H < 0.05)
    # restrict to the plate area (ignore outside)
    print(f"  removed volume vs blank: {src.volume - panel2.volume:.1f} mm^3")


if __name__ == "__main__":
    main()
