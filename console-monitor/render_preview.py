#!/usr/bin/env python3
"""Renders monitor_stl_preview.png: panel front, panel back, bezel, assembly."""
import os
import numpy as np
import trimesh
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from mpl_toolkits.mplot3d.art3d import Poly3DCollection

HERE = os.path.dirname(os.path.abspath(__file__))
panel = trimesh.load(os.path.join(HERE, "xj_console_monitor_panel.stl"), force="mesh")
bezel = trimesh.load(os.path.join(HERE, "xj_console_monitor_wedge_bezel.stl"), force="mesh")

# bezel placed on the pad, centred on the window (window centre X -12.1, Y -83.2)
placed = bezel.copy()
placed.apply_translation((-12.1 - 37.5, -83.2 - 23.5, 4.0))

BG = "#101614"
FG = "#f3efe4"
ACCENT = "#e0483e"

def shade(mesh, base):
    light = np.array([0.35, -0.45, 0.82])
    light /= np.linalg.norm(light)
    lam = np.clip(mesh.face_normals @ light, 0, 1)
    k = 0.38 + 0.62 * lam
    return np.c_[k * base[0], k * base[1], k * base[2], np.ones(len(k))]

def draw(ax, meshes, colors, elev, azim, title, bounds=None):
    allpts = []
    for m, c in zip(meshes, colors):
        pc = Poly3DCollection(m.triangles, facecolors=shade(m, c), edgecolors=(0, 0, 0, 0.18), linewidths=0.12)
        ax.add_collection3d(pc)
        allpts.append(m.bounds)
    b = np.array(bounds) if bounds is not None else np.vstack([np.vstack(allpts).min(0), np.vstack(allpts).max(0)])
    ctr = (b[0] + b[1]) / 2
    r = (b[1] - b[0]).max() / 2 * 1.02
    ax.set_xlim(ctr[0] - r, ctr[0] + r)
    ax.set_ylim(ctr[1] - r, ctr[1] + r)
    ax.set_zlim(ctr[2] - r, ctr[2] + r)
    ax.set_box_aspect((1, 1, 1))
    ax.view_init(elev=elev, azim=azim)
    try:
        ax._dist = 6.0
    except Exception:
        pass
    ax.set_axis_off()
    ax.set_facecolor(BG)
    ax.set_title(title, color=FG, fontsize=13, pad=-6)

GREY = np.array([0.62, 0.64, 0.66])
BRASS = np.array([0.80, 0.64, 0.36])

fig = plt.figure(figsize=(18, 12), facecolor=BG)
fig.suptitle("XJ Scan console monitor  -  modified Thingiverse 7311588 blank (pre-96 XJ lower console tray)",
             color=FG, fontsize=17, y=0.975)

ax = fig.add_subplot(2, 3, 1, projection="3d"); draw(ax, [panel], [GREY], 90, -90, "Panel - front (pad side)")
ax = fig.add_subplot(2, 3, 2, projection="3d"); draw(ax, [panel], [GREY], -90, -90, "Panel - back (pocket + mounting holes)")
ax = fig.add_subplot(2, 3, 3, projection="3d"); draw(ax, [panel], [GREY], 32, -60, "Panel - angled")
ax = fig.add_subplot(2, 3, 4, projection="3d"); draw(ax, [bezel], [BRASS], 22, -55, "10 deg wedge bezel - 75 x 47 mm")
ax = fig.add_subplot(2, 3, 5, projection="3d"); draw(ax, [bezel], [BRASS], 4, 0, "Bezel - side: 1.6 mm front, 9.9 mm rear")
ax = fig.add_subplot(2, 3, 6, projection="3d"); draw(ax, [panel, placed], [GREY, BRASS], 28, -70, "Assembly - bezel on the pad")

notes = (
    "Window 57.0 x 30.0 mm (2.42in SSD1309 viewing area 57.0 x 29.5), centre 13 mm left of pad centre   |   "
    "rear pocket 73.2 x 44.2 x 1.0 mm deep for a 72 x 43 mm OLED PCB   |   4 x 2.4 mm mounting holes, 66 x 37 mm pitch (assumed - measure)   |   "
    "EC11 bushing hole 7.5 mm, centre 18 mm right of the PCB edge   |   print panel pad-side up, ASA or PETG"
)
fig.text(0.5, 0.02, notes, color=FG, fontsize=10.5, ha="center", wrap=True)
plt.tight_layout(rect=(0, 0.035, 1, 0.96))
out = os.path.join(HERE, "monitor_stl_preview.png")
fig.savefig(out, dpi=110, facecolor=BG)
print("wrote", out)
