"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { navLinkClick, type SidebarGroup, type SidebarLink } from "@/components/nav/SidebarNav";
import { toStorePath } from "@/lib/section";

/*
 * The Home page: a half spider web anchored in the top-left corner. One thick thread runs to a card for each section the
 * person may open, and the card opens that section's dashboard. The section's pages sit on the web's rings, in the gap
 * between its thread and the next one (never on a thread), and when there are more than fit, the rest hang from a dot on
 * its thread under a "+n more" pill. The UATH logo hangs from the web's top
 * edge as a swinging spider.
 *
 * The threads, rings and cards sit at fixed places on a 1440-wide board (the approved design), and the board is scaled to
 * the width of the page. A section the person cannot open leaves its thread out; the web itself stays. The pages are laid
 * out along each thread by layoutSection(), so they fit however many a person has. Where the board would be too small to
 * read the board scrolls sideways, and on a phone the same links are shown as plain lists.
 */

const BOARD_W = 1440;
const BOARD_H = 895;
/** The design's board started 60px higher, under its own header; the app has its own header, so the board is shifted up. */
const SHIFT_Y = 105;
/** The board is also pulled left, so the web's corner sits at the very edge of the page, just under the header. */
const SHIFT_X = 40;
/** The web is never drawn smaller than this, where its text gets too small to read: in a narrower space it scrolls sideways. */
const MIN_BOARD_WIDTH = 880;
/** Narrower than this is a phone, which gets the plain lists. */
const PHONE_WIDTH = 600;

const GREEN = "#5E9E6A";
const SILK = "#6FA97B";
/** How faint everything else on the web goes while a "+n more" is open. */
const FADED = 0.18;
const ORIGIN: [number, number] = [60, 110];

type Icon = React.ReactNode;
const ICONS: Record<string, Icon> = {
  store: <path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" />,
  outlet: <path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5" />,
  lab: <path d="M9 3h6M10 3v6L4.5 19a1.5 1.5 0 001.3 2.2h12.4a1.5 1.5 0 001.3-2.2L14 9V3M7.5 15h9" />,
  reports: <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8zM14 3v5h5M9 13h6M9 17h6" />,
  admin: <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />,
  attention: <path d="M12 3L2 20h20zM12 10v4M12 17.5v.5" />,
  profile: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
    </>
  ),
};

type SectionKey = "Store" | "Outlet" | "Lab" | "Reports" | "Admin" | "needs-attention" | "profile";

interface SlotDef {
  key: SectionKey;
  label: string;
  icon: keyof typeof ICONS;
  /** Top-left corner of the card. */
  card: [number, number];
  /** The thread's bend point; it runs from the corner of the web to the middle of the card. */
  bend: [number, number];
}

const SLOTS: SlotDef[] = [
  { key: "Store", label: "Store", icon: "store", card: [1005, 284], bend: [572, 284] },
  { key: "Outlet", label: "Outlet", icon: "outlet", card: [922, 409], bend: [522, 341] },
  { key: "Lab", label: "Lab", icon: "lab", card: [802, 522], bend: [455, 388] },
  { key: "Reports", label: "Reports", icon: "reports", card: [650, 617], bend: [372, 426] },
  { key: "Admin", label: "Admin", icon: "admin", card: [471, 693], bend: [277, 451] },
  { key: "needs-attention", label: "Needs attention", icon: "attention", card: [271, 759], bend: [172, 470] },
  { key: "profile", label: "Profile", icon: "profile", card: [42, 786], bend: [56, 467] },
];

const CARD_W = 216;

/** A section's place on the web: its own details, and where it sits along the fan of threads (`f`: 0 is the first design place, 6 the last, and it may fall between two). */
interface Slot extends SlotDef {
  f: number;
}
const CARD_H = 52;

// The web's own lines: five rings that link the cards, and the two edges.
const RINGS = [
  "M366,101 Q309,126 332,156 Q288,163 318,188 Q272,189 294,217 Q247,213 261,242 Q215,232 220,262 Q178,246 174,276 Q136,257 122,287 Q88,263 64,288 Q66,261 70,282",
  "M611,98 Q508,134 550,178 Q472,194 527,237 Q444,242 485,290 Q401,285 427,336 Q345,321 356,374 Q278,349 272,402 Q203,371 180,425 Q119,383 76,429 Q73,381 74,420",
  "M856,99 Q707,139 769,189 Q657,214 738,274 Q618,285 680,352 Q558,348 599,422 Q479,403 497,479 Q384,446 378,522 Q277,480 246,559 Q155,500 96,569 Q81,500 73,558",
  "M1101,104 Q907,140 989,187 Q843,224 951,299 Q795,318 879,404 Q720,403 775,497 Q618,477 644,576 Q496,537 490,637 Q356,586 319,689 Q199,616 124,708 Q91,619 67,696",
  "M1285,110 Q1057,139 1155,178 Q983,225 1113,310 Q930,336 1030,435 Q843,438 910,548 Q726,528 758,643 Q583,601 579,719 Q420,662 379,785 Q236,702 150,812 Q99,709 60,800",
];
const EDGES = ["M60,110 Q672,86 1285,110", "M60,110 Q88,455 60,800"];

// The spider's eight legs, hanging from the end of the dragline.
const LEGS = [
  "-39,497 -68,447 -91,480", "-56,524 -85,490 -108,536", "-56,556 -85,538 -108,596", "-39,583 -68,581 -91,652",
  "39,497 68,447 91,480", "56,524 85,490 108,536", "56,556 85,538 108,596", "39,583 68,581 91,652",
];

const SPLINES = "0.4 0 0.6 1;0.4 0 0.6 1;0.4 0 0.6 1;0.4 0 0.6 1";
const KEY_TIMES = "0;.25;.5;.75;1";

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
function subscribeMotion(onChange: () => void) {
  const query = window.matchMedia(reducedMotionQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
/** True when the device asks for no movement. The ropes' bending is drawn in SVG, so CSS alone cannot switch it off. */
function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeMotion, () => window.matchMedia(reducedMotionQuery).matches, () => false);
}

/** A rope that bows one way, straightens and bows the other way, ending at (endX, len) from (0, 0). */
function Rope({ len, endX = 0, dur, begin, width, color, still, bow = [6, -3, 6, 15, 6] }: {
  len: number; endX?: number; dur: number; begin: number; width: number; color: string; still: boolean; bow?: number[];
}) {
  const shape = (b: number) => `M0,0 Q${endX / 2 + b},${len / 2} ${endX},${len}`;
  return (
    <path d={shape(bow[0])} fill="none" stroke={color} strokeWidth={width}>
      {still ? null : (
        <animate attributeName="d" dur={`${dur}s`} begin={`${begin}s`} repeatCount="indefinite" calcMode="spline" keyTimes={KEY_TIMES} keySplines={SPLINES} values={bow.map(shape).join(";")} />
      )}
    </path>
  );
}

// --- laying the pages out along a thread -------------------------------------------------------------

interface Box { x0: number; y0: number; x1: number; y1: number }
const overlaps = (a: Box, b: Box) => !(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0);

const PILL_H = 32;
/** The pages' pills are slimmer than the "+n more" pill (see .wh-pill in globals.css), so that four fit across the gaps between threads. */
const PAGE_H = 24;
const pageWidth = (label: string) => label.length * 7 + 26;
/** How near a pill may come to a thread's middle line: half the thread's width and some air. */
const CLEAR = 6;
/** Pills stay straight (no tilt), so every label reads the same way. */
const MAX_TILT = 0;
/** A pill's width from its words (13px semibold text, 14px padding and a 2px border each side). */
const pillWidth = (label: string) => label.length * 7.6 + 32;
/** Pages kept above the thread: one for each wavy arc. The rest go on the arcs below if those are free, then under "+n more". */
const MAX_ON_THREAD = 5;
const DROP_LEN = 46;
/** The nearest to the web's corner a "+n more" dot may sit on its thread. */
const FIRST_AT = 200;

interface ThreadPoint { x: number; y: number; angle: number; s: number }

/** The thread as points along its length, so a page can be put at a distance from the corner. */
function sampleThread(slot: SlotDef): ThreadPoint[] {
  const [bx, by] = slot.bend;
  const ex = slot.card[0] + CARD_W / 2;
  const ey = slot.card[1] + CARD_H / 2;
  const points: ThreadPoint[] = [];
  let s = 0;
  for (let i = 0; i <= 240; i++) {
    const t = i / 240;
    const u = 1 - t;
    const x = u * u * ORIGIN[0] + 2 * u * t * bx + t * t * ex;
    const y = u * u * ORIGIN[1] + 2 * u * t * by + t * t * ey;
    const angle = Math.atan2(2 * u * (by - ORIGIN[1]) + 2 * t * (ey - by), 2 * u * (bx - ORIGIN[0]) + 2 * t * (ex - bx));
    if (i > 0) s += Math.hypot(x - points[i - 1].x, y - points[i - 1].y);
    points.push({ x, y, angle, s });
  }
  return points;
}

function pointAt(points: ThreadPoint[], s: number): ThreadPoint {
  for (let i = 1; i < points.length; i++) {
    if (points[i].s >= s) {
      const a = points[i - 1];
      const b = points[i];
      const f = (s - a.s) / (b.s - a.s || 1);
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, angle: b.angle, s };
    }
  }
  return points[points.length - 1];
}

interface Placed { item: SidebarLink; x: number; y: number; rot: number }
interface Laid { named: Placed[]; rest: SidebarLink[]; drop: { x: number; y: number } | null }

type Pt = [number, number];

/** A ring is a chain of curves, each joining one thread to the next. This lists them as [start, control, end]. */
function ringCurves(d: string): [Pt, Pt, Pt][] {
  const n = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const curves: [Pt, Pt, Pt][] = [];
  let from: Pt = [n[0], n[1]];
  for (let i = 2; i + 3 < n.length; i += 4) {
    const to: Pt = [n[i + 2], n[i + 3]];
    curves.push([from, [n[i], n[i + 1]], to]);
    from = to;
  }
  return curves;
}
const RING_CURVES = RINGS.map(ringCurves);
/** The rings still run past the place of a thread that is no longer drawn (the old Dashboard), so the curve that joins thread n to thread n + 1 is number n + 2. */
const FIRST_THREAD_CURVE = 2;
const mid = (ps: Pt[]): Pt => [ps.reduce((s, p) => s + p[0], 0) / ps.length, ps.reduce((s, p) => s + p[1], 0) / ps.length];

/** The web's top edge as points, so a page can keep clear of it like of a thread. */
function sampleEdge(): ThreadPoint[] {
  const points: ThreadPoint[] = [];
  let s = 0;
  for (let i = 0; i <= 240; i++) {
    const t = i / 240;
    const u = 1 - t;
    const x = u * u * 60 + 2 * u * t * 672 + t * t * 1285;
    const y = u * u * 110 + 2 * u * t * 86 + t * t * 110;
    const angle = Math.atan2(2 * u * (86 - 110) + 2 * t * (110 - 86), 2 * u * (672 - 60) + 2 * t * (1285 - 672));
    if (i > 0) s += Math.hypot(x - points[i - 1].x, y - points[i - 1].y);
    points.push({ x, y, angle, s });
  }
  return points;
}

type Curve = [Pt, Pt, Pt];

/** Where each ring meets each of the design's threads, as a fraction of the thread's length. */
const ANCHOR_T = RING_CURVES.map((curves) =>
  SLOTS.map((slot, k) => {
    const points = sampleThread(slot);
    const [x, y] = curves[k + 1][2];
    let best = points[0];
    for (const p of points) if (Math.hypot(p.x - x, p.y - y) < Math.hypot(best.x - x, best.y - y)) best = p;
    return best.s / points[points.length - 1].s;
  }),
);

/** A curve's bow, measured along and across its chord in chord lengths, so the same bow can be put on another chord. */
function bowOf([p0, c, p1]: Curve): [number, number] {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const len = Math.hypot(dx, dy) || 1;
  const ex = dx / len;
  const ey = dy / len;
  const vx = c[0] - (p0[0] + p1[0]) / 2;
  const vy = c[1] - (p0[1] + p1[1]) / 2;
  return [(vx * ex + vy * ey) / len, (-vx * ey + vy * ex) / len];
}

/** A curve between two points with the given bow. */
function bowed(p0: Pt, p1: Pt, [a, b]: [number, number]): Curve {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const len = Math.hypot(dx, dy) || 1;
  const ex = dx / len;
  const ey = dy / len;
  return [p0, [(p0[0] + p1[0]) / 2 + len * (a * ex - b * ey), (p0[1] + p1[1]) / 2 + len * (a * ey + b * ex)], p1];
}

/**
 * The place of a section among the design's threads, `f` along the fan: the card and the thread's bend are worked out
 * between the two design places either side, so any number of sections can be spread evenly over the whole page.
 */
function placeSlot(slot: Slot, f: number): Slot {
  const k = Math.min(Math.floor(f), SLOTS.length - 2);
  const u = f - k;
  const mix = (p: Pt, q: Pt): Pt => [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u];
  return { ...slot, f, card: mix(SLOTS[k].card, SLOTS[k + 1].card), bend: mix(SLOTS[k].bend, SLOTS[k + 1].bend) };
}

/**
 * What is drawn of each ring: one wavy arc from the web's top edge down to the first thread, then one arc between each pair
 * of neighbouring threads, so the number of arcs always matches the number of threads. Each arc keeps the bow of the design's
 * curve at that place of the web, and meets each thread at the same fraction of its length as the design's rings do.
 * `arcs[ring][i]` is the arc that ends on section i's thread.
 */
function webGeometry(slots: Slot[]): { arcs: Curve[][]; paths: string[] } {
  if (slots.length === 0) return { arcs: RING_CURVES.map(() => []), paths: [] };
  const threads = slots.map((s) => sampleThread(s));
  // Only a web whose last thread is the design's last one reaches the left edge; a shorter one ends at its last thread.
  const reachesEdge = slots[slots.length - 1].f === SLOTS.length - 1;
  const arcs: Curve[][] = [];
  const paths: string[] = [];
  RING_CURVES.forEach((curves, r) => {
    const anchors: Pt[] = slots.map((s, i) => {
      const k = Math.min(Math.floor(s.f), SLOTS.length - 2);
      const t = ANCHOR_T[r][k] + (ANCHOR_T[r][k + 1] - ANCHOR_T[r][k]) * (s.f - k);
      const p = pointAt(threads[i], t * threads[i][threads[i].length - 1].s);
      return [p.x, p.y];
    });
    // The first arc is the design's two old curves (through the place of the thread that is no longer drawn) joined into one.
    const list: Curve[] = [bowed(curves[0][0], anchors[0], bowOf([curves[0][0], mid([curves[0][1], curves[1][1]]), curves[1][2]]))];
    for (let i = 1; i < slots.length; i++) {
      const n = Math.min(Math.floor((slots[i - 1].f + slots[i].f) / 2), SLOTS.length - 2);
      list.push(bowed(anchors[i - 1], anchors[i], bowOf(curves[n + FIRST_THREAD_CURVE])));
    }
    arcs.push(list);
    let d = `M${list[0][0].join(",")}${list.map(([, c, e]) => ` Q${c.join(",")} ${e.join(",")}`).join("")}`;
    if (reachesEdge) {
      const [, c, e] = curves[curves.length - 1];
      d += ` Q${c.join(",")} ${e.join(",")}`;
    }
    paths.push(d);
  });
  return { arcs, paths };
}

/** How far (d) the thread is from a point, and which way it runs there. */
function nearestOn(points: ThreadPoint[], x: number, y: number): { d: number; angle: number } {
  let d = Infinity;
  let angle = 0;
  for (const p of points) {
    const dist = Math.hypot(p.x - x, p.y - y);
    if (dist < d) {
      d = dist;
      angle = p.angle;
    }
  }
  return { d, angle };
}

/**
 * Tries to put a pill on a ring's curve between two neighbouring threads: at the middle of the curve, or a little to either
 * side. It must keep clear of both threads (its whole outline, not only its middle) and of everything in `taken`. It
 * tilts to run along the two threads.
 */
function fitOnCurve(curve: [Pt, Pt, Pt], label: string, a: ThreadPoint[], b: ThreadPoint[], taken: Box[]): { at: { x: number; y: number; rot: number }; box: Box } | null {
  const halfW = pageWidth(label) / 2;
  const halfH = PAGE_H / 2;
  const outline: Pt[] = [];
  for (const sx of [-1, -0.5, 0, 0.5, 1]) for (const sy of [-1, 1]) outline.push([sx * halfW, sy * halfH]);
  outline.push([-halfW, 0], [halfW, 0]);

  for (const f of [0.5, 0.44, 0.56, 0.38, 0.62, 0.32, 0.68]) {
    const u = 1 - f;
    const x = u * u * curve[0][0] + 2 * u * f * curve[1][0] + f * f * curve[2][0];
    const y = u * u * curve[0][1] + 2 * u * f * curve[1][1] + f * f * curve[2][1];
    const along = (nearestOn(a, x, y).angle + nearestOn(b, x, y).angle) / 2;
    const rot = Math.max(-MAX_TILT, Math.min(MAX_TILT, (along * 180) / Math.PI));
    const cos = Math.cos((rot * Math.PI) / 180);
    const sin = Math.sin((rot * Math.PI) / 180);
    const box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    let clear = true;
    for (const [px, py] of outline) {
      const rx = x + px * cos - py * sin;
      const ry = y + px * sin + py * cos;
      box.x0 = Math.min(box.x0, rx);
      box.y0 = Math.min(box.y0, ry);
      box.x1 = Math.max(box.x1, rx);
      box.y1 = Math.max(box.y1, ry);
      if (nearestOn(a, rx, ry).d < CLEAR || nearestOn(b, rx, ry).d < CLEAR) {
        clear = false;
        break;
      }
    }
    if (clear && !taken.some((t) => overlaps(box, t))) return { at: { x, y, rot }, box };
  }
  return null;
}

/**
 * Puts a section's pages on the web's rings, in the gap between its thread and the next one, one ring after another from
 * the corner outward. A page that fits on no ring (too wide for the gap, or it would touch a card or another page) goes
 * under "+n more" with the rest, which hangs from a dot on the section's own thread as near the card as it can be without
 * touching anything. Adds what it placed to `taken`.
 */
function layoutOnce(slot: Slot, items: SidebarLink[], taken: Box[], reserve: boolean, prev: Slot | undefined, next: Slot | undefined, above: (ring: number) => Curve, below?: (ring: number) => Curve): Laid {
  const points = sampleThread(slot);
  // The pages sit ABOVE their own thread: between it and the drawn thread before it (or the web's top edge for the first one).
  const abovePoints = prev ? sampleThread(prev) : sampleEdge();
  // The thread below, which the "+n more" strand must not touch.
  const nextPoints = next ? sampleThread(next) : [];
  const wanted = Math.min(items.length, MAX_ON_THREAD);
  // The thread runs under the card from its left edge; the "+n more" dot stops before it.
  const limit = (points.find((p) => p.x >= slot.card[0] - 24) ?? points[points.length - 1]).s;
  // With reserve, the "+n more" spot at the end of the thread is held first, and the pages are fitted around it.
  const reserved = reserve ? dropSpot(points, nextPoints, limit, Math.max(1, items.length - wanted), taken) : null;
  const blockers = reserved ? [...taken, reserved.box] : taken;

  const placed: Placed[] = [];
  const boxes: Box[] = [];
  const rest: SidebarLink[] = [];
  let ring = 0;
  let spare = 0;
  for (const item of items) {
    let spot: ReturnType<typeof fitOnCurve> = null;
    if (placed.length < wanted) {
      for (let r = ring; r < RING_CURVES.length && !spot; r++) {
        const curve = above(r);
        spot = curve ? fitOnCurve(curve, item.label, abovePoints, points, [...blockers, ...boxes]) : null;
        if (spot) ring = r + 1;
      }
    }
    // The arcs above are taken: carry on into the gap below, when the section there has no pages of its own.
    if (!spot && below) {
      for (let r = spare; r < RING_CURVES.length && !spot; r++) {
        const curve = below(r);
        spot = curve ? fitOnCurve(curve, item.label, points, nextPoints, [...blockers, ...boxes]) : null;
        if (spot) spare = r + 1;
      }
    }
    if (spot) {
      placed.push({ item, ...spot.at });
      boxes.push(spot.box);
    } else {
      rest.push(item);
    }
  }

  if (rest.length === 0) {
    taken.push(...boxes);
    return { named: placed, rest, drop: null };
  }

  const spot = reserved ?? dropSpot(points, nextPoints, limit, rest.length, [...taken, ...boxes]);
  if (spot) {
    taken.push(...boxes, spot.box);
    return { named: placed, rest, drop: { x: spot.x, y: spot.y } };
  }
  // No clear spot: hang it near the card anyway.
  const a = pointAt(points, Math.max(0, limit - 10));
  taken.push(...boxes);
  return { named: placed, rest, drop: { x: a.x, y: a.y } };
}

/** The "+n more" dot on a thread, as near the card as it can be without touching a blocker or the next thread. */
function dropSpot(points: ThreadPoint[], nextPoints: ThreadPoint[], limit: number, count: number, blockers: Box[]): { x: number; y: number; box: Box } | null {
  const half = (pillWidth(`+${count} more`) + 14) / 2;
  for (let s = limit - 10; s >= FIRST_AT; s -= 15) {
    const a = pointAt(points, s);
    const box = { x0: a.x - half, y0: a.y, x1: a.x + half, y1: a.y + DROP_LEN + PILL_H / 2 };
    const onNext = nextPoints.some((p) => p.x > box.x0 - 8 && p.x < box.x1 + 8 && p.y > box.y0 - 8 && p.y < box.y1 + 8);
    if (!onNext && !blockers.some((t) => overlaps(box, t))) return { x: a.x, y: a.y, box };
  }
  return null;
}

/** Lays a section out. When there are no more pages than arcs and one still did not fit, the "+n more" spot is held and the pages are fitted around it. */
function layoutSection(slot: Slot, items: SidebarLink[], taken: Box[], prev: Slot | undefined, next: Slot | undefined, above: (ring: number) => Curve, below?: (ring: number) => Curve): Laid {
  const probe = [...taken];
  // The arcs are filled first, so the "+n more" never takes one away. Its spot is found afterwards, below the thread.
  const first = layoutOnce(slot, items, probe, false, prev, next, above, below);
  if (first.rest.length === 0 || items.length > MAX_ON_THREAD) {
    taken.push(...probe.slice(taken.length));
    return first;
  }
  return layoutOnce(slot, items, taken, true, prev, next, above, below);
}

interface Section {
  slot: Slot;
  href: string;
  usageSide?: SidebarLink["usageSide"];
  /** Pages in the order the sidebar lists them, without the one the card opens. */
  items: SidebarLink[];
}

/** Each section's card opens that section's dashboard; the pages here are the rest. */
function isDashboard(href: string): boolean {
  const store = toStorePath(href);
  return store === "/dashboard" || href === "/lab/dashboard" || href === "/admin/overview";
}

/** Works out which sections this person has and what sits under each, from the same groups the sidebar uses. */
function sectionsFor(groups: SidebarGroup[]): Section[] {
  const out: Section[] = [];
  for (const def of SLOTS) {
    const slot: Slot = { ...def, f: 0 };
    if (slot.key === "needs-attention") {
      out.push({ slot, href: "/needs-attention", items: [] });
    } else if (slot.key === "profile") {
      out.push({ slot, href: "/profile", items: [] });
    } else {
      const all = groups.find((g) => g.title === slot.key)?.items ?? [];
      if (all.length === 0) continue;
      // Store opens its dashboard, Outlet its dashboard, Lab the lab dashboard, Admin the Overview. Reports has no
      // dashboard, so it opens its first page, which stays in the list. A role without the dashboard does the same.
      const dash = all.find((i) => isDashboard(i.href));
      const opens = dash ?? all[0];
      out.push({ slot, href: opens.href, usageSide: opens.usageSide, items: dash ? all.filter((i) => i !== dash) : all });
    }
  }
  // The sections this person has are spread evenly over the whole web, from the top edge to the left edge, so the gaps
  // between threads are equal and the web fills the page however many sections there are.
  const n = out.length;
  return out.map((s, i) => ({ ...s, slot: placeSlot(s.slot, n > 1 ? (i * (SLOTS.length - 1)) / (n - 1) : 0) }));
}

export function WebHome({ groups }: { groups: SidebarGroup[] }) {
  const pathname = usePathname();
  const still = useReducedMotion();
  const holder = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // The "+n more" that is open, by section; only one hangs open at a time.
  const [open, setOpen] = useState<SectionKey | null>(null);

  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    // Fires once when it starts watching, so the first width arrives the same way as every later change.
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as Element | null)?.closest?.("[data-wh-open]")) setOpen(null);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const sections = useMemo(() => sectionsFor(groups), [groups]);
  // The rings follow the threads that are drawn: one arc between each pair, however many sections this person has.
  const web = useMemo(() => webGeometry(sections.map((s) => s.slot)), [sections]);
  // Where each section's pages sit. Cards are fixed, so they are laid out first, and the sections in order after them.
  const laid = useMemo(() => {
    const taken: Box[] = sections.map(({ slot: s }) => ({ x0: s.card[0], y0: s.card[1], x1: s.card[0] + CARD_W, y1: s.card[1] + CARD_H }));
    const result = new Map<SectionKey, Laid>();
    sections.forEach((s, i) => {
      const spareGap = sections[i + 1] && sections[i + 1].items.length === 0;
      if (s.items.length > 0) result.set(s.slot.key, layoutSection(s.slot, s.items, taken, sections[i - 1]?.slot, sections[i + 1]?.slot, (r) => web.arcs[r][i], spareGap ? (r) => web.arcs[r][i + 1] : undefined));
    });
    return result;
  }, [sections, web]);

  const board = width >= PHONE_WIDTH;
  const scale = Math.min(1, Math.max(width, MIN_BOARD_WIDTH) / BOARD_W);
  const scrolls = width < MIN_BOARD_WIDTH;

  return (
    <div ref={holder} className="w-full">
      {width === 0 ? null : board ? (
        <div className={scrolls ? "overflow-x-auto" : undefined}>
        <div style={{ height: BOARD_H * scale, ...(scrolls ? { width: BOARD_W * scale, overflow: "hidden" } : {}) }} className="relative">
          <div
            className="wh-board relative bg-white"
            // The drawing is shifted up inside the board. The clip stops its see-through top from covering the top bar and
            // taking the clicks meant for the bell and Devices. The sides and bottom stay open for the hanging lists.
            style={{ width: BOARD_W, height: BOARD_H, transform: `scale(${scale})`, transformOrigin: "0 0", clipPath: "inset(-16px -999px -999px -999px)" }}
          >
            <div className="absolute inset-0" style={{ transform: `translate(-${SHIFT_X}px, -${SHIFT_Y}px)` }}>
              <svg width={BOARD_W} height={900} className="absolute top-0 left-0" style={{ opacity: open ? FADED : 1, transition: "opacity .2s" }} aria-hidden="true">
                {web.paths.map((d) => <path key={d} d={d} fill="none" stroke="#C6DECC" strokeWidth={2} strokeLinecap="round" />)}
                {EDGES.map((d) => <path key={d} d={d} fill="none" stroke="#9CC8A6" strokeWidth={2.5} strokeLinecap="round" />)}
                {sections.map(({ slot }) => (
                  <path
                    key={slot.key}
                    d={`M60,110 Q${slot.bend[0]},${slot.bend[1]} ${slot.card[0] + CARD_W / 2},${slot.card[1] + CARD_H / 2}`}
                    fill="none"
                    stroke={GREEN}
                    strokeWidth={5}
                    strokeLinecap="round"
                  />
                ))}
              </svg>

              {sections.map((s) => (
                <Link
                  key={s.slot.key}
                  href={s.href}
                  onClick={(e) => navLinkClick(e, { href: s.href, usageSide: s.usageSide }, pathname)}
                  className="wh-card"
                  style={{ left: s.slot.card[0], top: s.slot.card[1], opacity: open && open !== s.slot.key ? FADED : 1, transition: "opacity .2s" }}
                >
                  <span className="wh-ico">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#2F6B3F" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      {ICONS[s.slot.icon]}
                    </svg>
                  </span>
                  {s.slot.label}
                </Link>
              ))}

              {sections.map((s, index) => {
                const l = laid.get(s.slot.key);
                if (!l) return null;
                return (
                  <div key={s.slot.key}>
                    {l.named.map((p) => (
                      <Link
                        key={p.item.href}
                        href={p.item.href}
                        onClick={(e) => navLinkClick(e, p.item, pathname)}
                        className="wh-pill"
                        style={{ left: p.x, top: p.y, transform: `translate(-50%,-50%) rotate(${p.rot}deg)`, opacity: open ? FADED : 1, transition: "opacity .2s" }}
                      >
                        {p.item.label}
                      </Link>
                    ))}
                    {l.drop && l.rest.length > 0 ? (
                      <Drop
                        x={l.drop.x}
                        y={l.drop.y}
                        delay={-0.9 * (index + 1)}
                        rest={l.rest}
                        isOpen={open === s.slot.key}
                        dim={open !== null && open !== s.slot.key}
                        onToggle={() => setOpen((cur) => (cur === s.slot.key ? null : s.slot.key))}
                        pathname={pathname}
                        still={still}
                      />
                    ) : null}
                  </div>
                );
              })}

              {/* The spider: the dragline, its legs and the logo swing together from the end of the web's top edge. */}
              <div className="wh-swing" style={{ position: "absolute", left: 1285, top: 110, width: 0, height: 0, opacity: open ? FADED : 1, transition: "opacity .2s" }}>
                <svg width="1" height="1" className="absolute top-0 left-0 overflow-visible" aria-hidden="true">
                  <Rope len={480} dur={6.8} begin={0} width={3} color="#3D7A4E" still={still} bow={[12, -18, 12, 42, 12]} />
                  {LEGS.map((points) => (
                    <polyline key={points} points={points} fill="none" stroke="#2B4A35" strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" />
                  ))}
                </svg>
                <div className="absolute overflow-hidden rounded-full bg-white" style={{ left: -60, top: 480, width: 120, height: 120, border: "5px solid #3D7A4E" }}>
                  <Image src="/logo/UATH-Logo.png" alt="UATH" width={120} height={120} className="h-full w-full object-contain" priority />
                </div>
              </div>
            </div>
          </div>
        </div>
        </div>
      ) : (
        <PlainLists sections={sections} pathname={pathname} />
      )}
    </div>
  );
}

/** One "+n more": a strand from a dot on the thread, the pill on its end, and the rest hanging below it on strands of their own. */
function Drop({ x, y, delay, rest, isOpen, dim, onToggle, pathname, still }: {
  x: number; y: number; delay: number; rest: SidebarLink[]; isOpen: boolean; dim: boolean; onToggle: () => void; pathname: string; still: boolean;
}) {
  const ROW = 46;
  return (
    <div className="wh-drop" data-wh-open={isOpen ? "" : undefined} style={{ left: x, top: y, animationDelay: `${delay}s`, zIndex: isOpen ? 30 : undefined, opacity: dim ? FADED : 1, transition: "opacity .2s" }}>
      <svg width="1" height="1" className="absolute top-0 left-0 overflow-visible" aria-hidden="true">
        <Rope len={DROP_LEN} dur={5.2} begin={delay} width={2} color={SILK} still={still} bow={[0, 0, 0, 0, 0]} />
        <circle cx="0" cy="0" r="4.5" fill={GREEN} />
      </svg>
      <div className="wh-more" style={{ top: DROP_LEN }}>
        <button type="button" className="wh-pillb" aria-expanded={isOpen} onClick={onToggle}>
          +{rest.length} more
        </button>
        {isOpen ? (
          <div className="wh-hang">
            <svg width="1" height="1" className="absolute top-0 left-0 overflow-visible" aria-hidden="true">
              {rest.map((item, i) => {
                const top = 36 + ROW * i;
                // One straight column: the first page hangs from the "+n more" pill, and each one below hangs from the one above it.
                const d = i === 0 ? `M0,-2 L0,${top}` : `M0,${top - ROW + 32} L0,${top}`;
                return <path key={item.href} d={d} fill="none" stroke={SILK} strokeWidth={2} />;
              })}
            </svg>
            {rest.map((item, i) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={(e) => navLinkClick(e, item, pathname)}
                className="wh-hp"
                style={{ left: 0, top: 36 + ROW * i }}
              >
                {item.label}
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The same links as the web, as plain lists, for windows too narrow to read the web in. */
function PlainLists({ sections, pathname }: { sections: Section[]; pathname: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {sections.map((s) => (
        <div key={s.slot.key} className="rounded-xl border border-line bg-surface p-3">
          <Link
            href={s.href}
            onClick={(e) => navLinkClick(e, { href: s.href, usageSide: s.usageSide }, pathname)}
            className="flex items-center gap-3 rounded-lg px-2 py-2 text-base font-bold text-ink hover:bg-brand-soft"
          >
            <span className="wh-ico">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#2F6B3F" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {ICONS[s.slot.icon]}
              </svg>
            </span>
            {s.slot.label}
          </Link>
          {s.items.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-2 px-2 pb-1">
              {s.items.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={(e) => navLinkClick(e, item, pathname)}
                  className="rounded-full border-2 border-[#7DB58A] bg-[#DDF0E2] px-3 py-1 text-sm font-semibold text-[#1F5C30] hover:bg-[#C5E6CE]"
                >
                  {item.label}
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
