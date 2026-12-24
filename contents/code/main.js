.pragma library

// Types: JSDoc comments, checked by tests/typecheck.mjs (KWin ignores them).
/** @typedef {{x: number, y: number, width: number, height: number}} Rect */
/** @typedef {{fx: number, fy: number, fw: number, fh: number}} FracRect */
/** @typedef {{id: string, frac?: FracRect, floating?: boolean}} ZoneDef */
/** @typedef {{id: string, zones: ZoneDef[], apart?: boolean}} LayoutDef */
/** @typedef {{layout: number, zone: string}} ZoneHit */
/** @typedef {{card: LayoutDef, tiles: Object<string, Tile>}} CustomLayout */
/**
 * The KWin Window properties Snap Assist reads. A missing one counts as failing.
 * @typedef {{normalWindow?: boolean, resizeable?: boolean, fullScreen?: boolean,
 *     minimized?: boolean, skipTaskbar?: boolean, skipSwitcher?: boolean, output?: any,
 *     onAllDesktops?: boolean, desktops?: any[], deleted?: boolean,
 *     keepAbove?: boolean, transient?: boolean, transientFor?: any,
 *     maximizeMode?: number, tile?: any}} AssistWindow
 */
/** @typedef {{cols: number, rows: number, cardW: number, cardH: number, scroll: boolean}} AssistGrid */
/**
 * The parts of a KWin Tile read here: its Q_PROPERTYs (docs/kwin-notes.md).
 * Only custom (Meta+T) tiles have layoutDirection (0: floating).
 * @typedef {{relativeGeometry?: Rect | null, absoluteGeometry?: Rect | null,
 *     padding?: number, parent?: Tile | null, tiles?: (Tile | null)[] | null,
 *     layoutDirection?: number}} Tile
 */

// The layout cards the popup can show, KZones-style. Each card is one
// diagram; hovering one of its zones snaps the window to that zone. Every
// zone here is one of KWin's eight quick tiles (customLayoutOf makes the card
// of the user's Meta+T layout), and a card's zones never overlap
// and together cover the screen. Zone geometry is resolved live from the
// current KWin tile-grid splits (hSplit/vSplit) via zoneRectFrac, never from
// static percentages, so the diagrams and the overlay track the real grid
// while KWin re-tiles windows. Fixed order; zones are in hit-test order.
// A zone is only its id: ZONE_SLOTS holds the KWin slot that applies it.
/** @type {LayoutDef[]} */
var LAYOUTS = [
    {
        id: "columns",
        zones: [
            { id: "left" },
            { id: "right" }
        ]
    },
    {
        id: "rows",
        zones: [
            { id: "top" },
            { id: "bottom" }
        ]
    },
    {
        id: "quadrants",
        zones: [
            { id: "topLeft" },
            { id: "topRight" },
            { id: "bottomLeft" },
            { id: "bottomRight" }
        ]
    },
    {
        id: "leftHalfRightQuarters",
        zones: [
            { id: "left" },
            { id: "topRight" },
            { id: "bottomRight" }
        ]
    },
    {
        id: "rightHalfLeftQuarters",
        zones: [
            { id: "right" },
            { id: "topLeft" },
            { id: "bottomLeft" }
        ]
    },
    {
        id: "topHalfBottomQuarters",
        zones: [
            { id: "top" },
            { id: "bottomLeft" },
            { id: "bottomRight" }
        ]
    },
    {
        id: "bottomHalfTopQuarters",
        zones: [
            { id: "bottom" },
            { id: "topLeft" },
            { id: "topRight" }
        ]
    }
];

// KWin's eight quick tiles, in hit-test order (left, right, top, bottom, then
// the corners). Fixed, independent of which cards are shown.
/**
 * The zone overlay's look, one source: the popup's overlay and the edge-tiling
 * highlight (outline.qml) draw the same translucent accent fill and border.
 * @type {number}
 */
var OVERLAY_FILL_ALPHA = 0.5;

/** @type {number} */
var OVERLAY_BORDER_ALPHA = 0.85;

/** @type {string[]} */
var ZONE_IDS = ["left", "right", "top", "bottom",
    "topLeft", "topRight", "bottomLeft", "bottomRight"];
/** @type {string[]} */
var QUARTERS = ZONE_IDS.slice(4);

// The KWin slot that applies each zone.
/** @type {Object<string, string>} */
var ZONE_SLOTS = {
    left: "slotWindowQuickTileLeft",
    right: "slotWindowQuickTileRight",
    top: "slotWindowQuickTileTop",
    bottom: "slotWindowQuickTileBottom",
    topLeft: "slotWindowQuickTileTopLeft",
    topRight: "slotWindowQuickTileTopRight",
    bottomLeft: "slotWindowQuickTileBottomLeft",
    bottomRight: "slotWindowQuickTileBottomRight"
};

// The config keys of the seven card positions, left to right in the popup,
// and their defaults. A slot holds a card's catalogue index (0 = columns ...
// 6 = bottomHalfTopQuarters) or 7 for None ("no card here"). Position 1 offers no None in
// the settings page (the popup always has a card), so None sits last in the
// lists of positions 2-7 and every position stores the same numbers. By
// default the first three cards in catalogue order, as before the cards
// were configurable.
/** @type {string[]} */
var SLOT_KEYS = ["layoutSlot1", "layoutSlot2", "layoutSlot3", "layoutSlot4",
    "layoutSlot5", "layoutSlot6", "layoutSlot7"];
/** @type {number[]} */
var SLOT_DEFAULTS = [0, 1, 2, 7, 7, 7, 7];
// How many cards show when no slot holds one (the first ones, the old popup).
/** @type {number} */
var DEFAULT_LAYOUT_COUNT = 3;

// One slot's card index into LAYOUTS, or -1 for None. A missing key
// (undefined) is the slot's default. KWin reads the entry with the numeric
// default, so text KConfig cannot convert already arrives as that default
// (docs/kwin-notes.md); the value is checked anyway, as a hand-edited kwinrc
// can hold anything: an integer 0-6, as a number or a numeric string, is a
// card; anything else (7 included) is None.
/**
 * @param {*} value
 * @param {number} fallback
 * @returns {number}
 */
function slotCard(value, fallback) {
    if (value === undefined) value = fallback;
    var n = NaN;
    if (typeof value === "number") {
        n = value;
    } else if (typeof value === "string" && /^\s*[+-]?\d+(\.\d+)?\s*$/.test(value)) {
        n = Number(value);
    }
    if (n % 1 !== 0 || n < 0 || n >= LAYOUTS.length) return -1;
    return n;
}

// The cards to show, left to right, from the raw config value of each slot
// (in slot order). None slots are skipped, so the cards close up; a card
// chosen in more than one slot shows once, at its first slot. With no card
// in any slot, the first DEFAULT_LAYOUT_COUNT cards: an empty popup would be
// useless.
/**
 * @param {Array<*>} values
 * @returns {LayoutDef[]}
 */
function slotLayouts(values) {
    /** @type {LayoutDef[]} */
    var out = [];
    for (var i = 0; i < SLOT_KEYS.length; i++) {
        var card = slotCard(values[i], SLOT_DEFAULTS[i]);
        if (card >= 0 && out.indexOf(LAYOUTS[card]) < 0) out.push(LAYOUTS[card]);
    }
    return out.length > 0 ? out : LAYOUTS.slice(0, DEFAULT_LAYOUT_COUNT);
}

// A layout card's width on an ordinary wide screen, and the height it is kept
// within: 70 px at least on ultrawides, where the card grows wider instead,
// and 100 px at most on portrait screens, where a one-row popup must still
// fit the trigger band's default height.
var CARD_W = 130;
var CARD_MIN_H = 70;
var CARD_MAX_H = 100;
// Limits for a work area that is hardly a screen any more (a panel covering
// most of it); the shapes from 9:21 to 32:9, panels included, lie within.
var CARD_LEAST_W = 40;
var CARD_MOST_W = 320;

// The size (whole px) of a layout card on a screen whose work area is
// areaW x areaH: a small picture of it, so with its proportions. maxH is the
// room the popup has for a card in the trigger band; it lowers the ceiling
// but never below CARD_MIN_H.
/**
 * @param {number} areaW
 * @param {number} areaH
 * @param {number} maxH
 * @returns {{width: number, height: number}}
 */
function cardSize(areaW, areaH, maxH) {
    if (!(areaW > 0 && areaH > 0)) return { width: CARD_W, height: CARD_MIN_H };
    var ceiling = Math.min(CARD_MAX_H, Math.floor(maxH));
    var h = Math.max(CARD_MIN_H, Math.min(ceiling, CARD_W * areaH / areaW));
    var w = Math.max(CARD_LEAST_W, Math.min(CARD_MOST_W, h * areaW / areaH));
    return { width: Math.round(w), height: Math.round(h) };
}

// Whether two rects share area. A tenth of a pixel is rounding, not overlap.
/**
 * @param {Rect} a
 * @param {Rect} b
 * @returns {boolean}
 */
function rectsOverlap(a, b) {
    return a.x + 0.1 < b.x + b.width && b.x + 0.1 < a.x + a.width &&
        a.y + 0.1 < b.y + b.height && b.y + 0.1 < a.y + a.height;
}

// The spot (px, square) the card keeps clear on every floating tile to aim
// at, whatever lies in front of it; smaller when a stack has no room for it.
var CLEAR_SPOT = 14;

// Whether the tile `i` of `rects` (back to front) shows such a spot. If it
// shows one at all, it shows one against its own or a covering tile's edges.
/**
 * @param {Rect[]} rects
 * @param {number} i
 * @returns {boolean}
 */
function hasClearSpot(rects, i) {
    var r = rects[i];
    var w = Math.min(CLEAR_SPOT, r.width);
    var h = Math.min(CLEAR_SPOT, r.height);
    var front = rects.slice(i + 1).filter(function (f) { return rectsOverlap(f, r); });
    var xs = [r.x];
    var ys = [r.y];
    front.forEach(function (f) {
        xs.push(f.x - w, f.x + f.width);
        ys.push(f.y - h, f.y + f.height);
    });
    return xs.some(function (x) {
        return x >= r.x && x + w <= r.x + r.width && ys.some(function (y) {
            return y >= r.y && y + h <= r.y + r.height && !front.some(function (f) {
                return rectsOverlap(f, { x: x, y: y, width: w, height: h });
            });
        });
    });
}

// One axis of spreadTiles: each tile's new start and end. The edges of all
// tiles keep their order, so whatever lay left of, inside or in front of
// something still does; only the distances change, and only where a
// `crowded` tile needs it: a CLEAR_SPOT between its edge and the edge of a
// tile in front of it, or between two tiles in front of it. The tiles keep
// their size as far as `area` has the room; past that everything shrinks
// alike.
/**
 * @param {Rect[]} rects
 * @param {boolean[]} crowded
 * @param {Rect} area
 * @param {"x" | "y"} pos
 * @param {"width" | "height"} len
 * @returns {{start: number, end: number}[]}
 */
function spreadAxis(rects, crowded, area, pos, len) {
    // Tenths of a pixel: edges meant to line up do.
    var edges = rects.map(function (r, i) { return { at: Math.round(r[pos] * 10) / 10, tile: i, end: 0 }; })
        .concat(rects.map(function (r, i) { return { at: Math.round((r[pos] + r[len]) * 10) / 10, tile: i, end: 1 }; }))
        .sort(function (a, b) { return a.at - b.at || b.end - a.end || a.tile - b.tile; });
    /** @type {number[][]} */
    var rank = rects.map(function () { return [0, 0]; });
    edges.forEach(function (e, k) { rank[e.tile][e.end] = k; });

    // The distances to keep: from edge `from` to edge `to`, a tile's own
    // `size` or, without one, a clear spot.
    /** @type {{from: number, to: number, size: number}[]} */
    var gaps = [];
    /** @type {function(number, number, number): void} */
    var keep = function (from, to, size) {
        // Edges that line up stay so, but two tiles side by side make way.
        if (from < to && (edges[from].at < edges[to].at || edges[from].end > edges[to].end)) {
            gaps.push({ from: from, to: to, size: size });
        }
    };
    rects.forEach(function (r, i) {
        keep(rank[i][0], rank[i][1], r[len]);
        crowded.forEach(function (c, k) {
            if (!c || k >= i || !rectsOverlap(rects[k], r)) return;
            keep(rank[k][0], rank[i][0], 0);
            keep(rank[i][1], rank[k][1], 0);
            for (var j = k + 1; j < rects.length; j++) {
                if (rectsOverlap(rects[k], rects[j])) keep(rank[i][1], rank[j][0], 0);
            }
        });
    });

    /** @typedef {function({size: number}): number} Wanted */
    // Push the edges up, or down, until every distance holds.
    /** @type {function(number[], Wanted): number[]} */
    var pushUp = function (at, wanted) {
        for (var k = 0; k < at.length; k++) {
            if (k > 0) at[k] = Math.max(at[k], at[k - 1]);
            gaps.forEach(function (g) { if (g.to === k) at[k] = Math.max(at[k], at[g.from] + wanted(g)); });
        }
        return at;
    };
    /** @type {function(number[], Wanted): number[]} */
    var pushDown = function (at, wanted) {
        for (var k = at.length - 1; k >= 0; k--) {
            if (k < at.length - 1) at[k] = Math.min(at[k], at[k + 1]);
            gaps.forEach(function (g) { if (g.from === k) at[k] = Math.min(at[k], at[g.to] - wanted(g)); });
        }
        return at;
    };
    // The least room the distances take up together.
    /** @type {function(Wanted): number} */
    var room = function (wanted) { return pushUp(edges.map(function () { return 0; }), wanted)[edges.length - 1]; };

    var share = 1;
    /** @type {Wanted} */
    var wanted = function (g) { return g.size > 0 ? Math.max(g.size * share, Math.min(g.size, CLEAR_SPOT)) : CLEAR_SPOT; };
    while (share > 0.5 && room(wanted) > area[len]) share -= 0.1;
    if (room(wanted) > area[len]) {
        var unit = area[len] / room(function (g) { return g.size > 0 ? 2 : 1; });
        wanted = function (g) { return g.size > 0 ? Math.min(g.size, 2 * unit) : Math.min(CLEAR_SPOT, unit); };
    }

    // Halfway between making room towards the end and towards the start.
    var near = area[pos];
    var far = near + area[len];
    var places = edges.map(function (e) { return e.at; });
    var up = pushDown(pushUp(places.slice(), wanted).map(function (v) { return Math.min(v, far); }), wanted);
    var down = pushUp(pushDown(places.slice(), wanted).map(function (v) { return Math.max(v, near); }), wanted);
    return rank.map(function (k) {
        return { start: (up[k[0]] + down[k[0]]) / 2, end: (up[k[1]] + down[k[1]]) / 2 };
    });
}

// Floating tiles as the card draws them: `rects` (px, back to front) inside
// `area`, moved apart just enough that each one shows a clear spot. The
// same rects when all of them do already.
/**
 * @param {Rect[]} rects
 * @param {Rect} area
 * @returns {Rect[]}
 */
function spreadTiles(rects, area) {
    var out = rects;
    var crowded = rects.map(function () { return false; });
    // Making room for one tile can take it from another: look again, with
    // at least one more tile each time.
    for (;;) {
        var more = false;
        for (var i = 0; i < rects.length; i++) {
            if (!crowded[i] && !hasClearSpot(out, i)) crowded[i] = more = true;
        }
        if (!more) return out;
        var xs = spreadAxis(rects, crowded, area, "x", "width");
        var ys = spreadAxis(rects, crowded, area, "y", "height");
        out = rects.map(function (_, k) {
            return { x: xs[k].start, y: ys[k].start, width: xs[k].end - xs[k].start, height: ys[k].end - ys[k].start };
        });
    }
}

// Floating tiles back to front, as indices: a later one is in front, as KWin
// draws them, but one lying inside another is in front of that either way,
// or nothing would show of it. In shares of the screen; a hundredth over the
// edge is still inside.
/**
 * @param {Rect[]} rects
 * @returns {number[]}
 */
function floatingOrder(rects) {
    /** @type {number[]} */
    var order = [];
    var slack = 0.01;
    rects.forEach(function (r, i) {
        var at = 0;
        while (at < order.length) {
            var o = rects[order[at]];
            if (o.width * o.height < r.width * r.height && o.x >= r.x - slack && o.y >= r.y - slack &&
                    o.x + o.width <= r.x + r.width + slack && o.y + o.height <= r.y + r.height + slack) break;
            at++;
        }
        order.splice(at, 0, i);
    });
    return order;
}

// The card of the user's own Meta+T layout, from KWin's root tile of it, and
// its tiles by zone id; null with fewer than two tiles. Its zones carry
// their own shape on a cardW x cardH card (frac) and are listed topmost
// first, the order a hit tests them in (floatingOrder). The shape is the
// tile's own, but for floating tiles too well covered to aim at: those are
// drawn moved apart (spreadTiles). `apart`: a divider sets the card off from
// the others.
/**
 * @param {Tile | null} root
 * @param {number} cardW
 * @param {number} cardH
 * @returns {CustomLayout | null}
 */
function customLayoutOf(root, cardW, cardH) {
    /** @type {ZoneDef[]} */
    var zones = [];
    /** @type {Object<string, Tile>} */
    var tiles = {};
    // `own`: where `parent` is in KWin's layout; `drawn`: on the card.
    /** @type {function(Tile, Rect, Rect): void} */
    var collect = function (parent, own, drawn) {
        /** @type {Tile[]} */
        var kids = [];
        /** @type {Rect[]} */
        var places = [];
        /** @type {Rect[]} */
        var shapes = [];
        var listed = parent.tiles || [];
        for (var i = 0; i < listed.length; i++) {
            var tile = listed[i];
            var g = tile && tile.relativeGeometry;
            if (!tile || !g) continue;
            var place = { x: g.x, y: g.y, width: g.width, height: g.height };
            kids.push(tile);
            places.push(place);
            shapes.push(own === drawn ? place : {
                x: drawn.x + (g.x - own.x) * drawn.width / own.width,
                y: drawn.y + (g.y - own.y) * drawn.height / own.height,
                width: g.width * drawn.width / own.width,
                height: g.height * drawn.height / own.height
            });
        }
        var floating = parent.layoutDirection === 0;
        var order = floating ? floatingOrder(places) : kids.map(function (_, k) { return k; });
        if (floating) {
            /** @type {function(Rect): Rect} */
            var onCard = function (r) {
                return { x: r.x * cardW, y: r.y * cardH, width: r.width * cardW, height: r.height * cardH };
            };
            var stack = order.map(function (k) { return onCard(shapes[k]); });
            var spread = spreadTiles(stack, onCard(drawn));
            if (spread !== stack) {
                order.forEach(function (k, n) {
                    var r = spread[n];
                    shapes[k] = { x: r.x / cardW, y: r.y / cardH, width: r.width / cardW, height: r.height / cardH };
                });
            }
        }
        order.forEach(function (k) {
            var s = shapes[k];
            if ((kids[k].tiles || []).length > 0) {
                collect(kids[k], places[k], s);
                return;
            }
            var id = "tile" + zones.length;
            tiles[id] = kids[k];
            zones.unshift({ id: id, frac: { fx: s.x, fy: s.y, fw: s.width, fh: s.height }, floating: floating });
        });
    };
    var whole = { x: 0, y: 0, width: 1, height: 1 };
    if (root) collect(root, whole, whole);
    return zones.length < 2 ? null : { card: { id: "custom", zones: zones, apart: true }, tiles: tiles };
}

// The tiles in front of the one with zone id `id`, lowest first: those on
// top of it, and those on top of one of these, so that raising their windows
// in this order keeps every one of them where it belongs.
/**
 * @param {CustomLayout} layout
 * @param {string} id
 * @returns {Tile[]}
 */
function tilesInFront(layout, id) {
    var ids = layout.card.zones.map(function (z) { return z.id; });
    var own = tileWindowRect(layout.tiles[id]);
    /** @type {Tile[]} */
    var front = [];
    if (!own) return front;
    var rects = [own];
    for (var i = ids.indexOf(id) - 1; i >= 0; i--) {
        var rect = tileWindowRect(layout.tiles[ids[i]]);
        if (rect && rects.some(rectsOverlap.bind(null, rect))) {
            front.push(layout.tiles[ids[i]]);
            rects.push(rect);
        }
    }
    return front;
}

// What shows of `rect` behind the rects `covers`, as rects side by side.
/**
 * @param {Rect} rect
 * @param {Rect[]} covers
 * @returns {Rect[]}
 */
function uncoveredParts(rect, covers) {
    return covers.reduce(function (parts, c) {
        /** @type {Rect[]} */
        var left = [];
        parts.forEach(function (p) {
            var x1 = Math.max(p.x, Math.min(p.x + p.width, c.x));
            var x2 = Math.max(p.x, Math.min(p.x + p.width, c.x + c.width));
            var y1 = Math.max(p.y, Math.min(p.y + p.height, c.y));
            var y2 = Math.max(p.y, Math.min(p.y + p.height, c.y + c.height));
            if (x1 === x2 || y1 === y2) {
                left.push(p);
                return;
            }
            left.push({ x: p.x, y: p.y, width: p.width, height: y1 - p.y },
                { x: p.x, y: y1, width: x1 - p.x, height: y2 - y1 },
                { x: x2, y: y1, width: p.x + p.width - x2, height: y2 - y1 },
                { x: p.x, y: y2, width: p.width, height: p.y + p.height - y2 });
        });
        return left.filter(function (p) { return p.width > 0 && p.height > 0; });
    }, [rect]);
}

// Where KWin puts a window in a tile (Tile::windowGeometry, which scripts
// can't read): the tile less its padding, whole at the work area's edges and
// half between tiles. Quick tiles have none.
/**
 * @param {Tile} tile
 * @returns {Rect | null}
 */
function tileWindowRect(tile) {
    var g = tile.absoluteGeometry;
    var f = tile.relativeGeometry;
    if (!g || !f) return null;
    var pad = tile.padding || 0;
    var left = f.x > 0 ? pad / 2 : pad;
    var top = f.y > 0 ? pad / 2 : pad;
    var right = f.x + f.width < 1 ? pad / 2 : pad;
    var bottom = f.y + f.height < 1 ? pad / 2 : pad;
    return { x: g.x + left, y: g.y + top, width: g.width - left - right, height: g.height - top - bottom };
}

// Columns and rows of the card grid. Cards keep their size; as many as fit
// the area (less `chrome`, the popup's frame, padding and side margin) go in
// one row, and when they do not all fit the rows are balanced (7 cards that
// fit 6 per row become 4 + 3, not 6 + 1). Always at least one cell.
/**
 * @param {number} count
 * @param {number} areaWidth
 * @param {number} cardW
 * @param {number} gap
 * @param {number} chrome
 * @returns {{cols: number, rows: number}}
 */
function cardGrid(count, areaWidth, cardW, gap, chrome) {
    var n = Math.max(1, count);
    var maxCols = Math.max(1, Math.floor((areaWidth - chrome + gap) / (cardW + gap)));
    var rows = Math.ceil(n / maxCols);
    return { cols: Math.ceil(n / rows), rows: rows };
}

// The divider before a card set apart (LayoutDef.apart, always the last
// one): a line this wide, with the cards' usual gap on both sides.
/** @type {number} */
var DIVIDER_W = 1;

// The room the divider adds to the row of the last card: none when no card
// is set apart, or when it starts a row of its own.
/**
 * @param {LayoutDef[]} layouts
 * @param {number} cols
 * @param {number} gap
 * @returns {number}
 */
function dividerRoom(layouts, cols, gap) {
    var last = layouts.length - 1;
    return last >= 0 && layouts[last].apart && last % cols > 0 ? gap + DIVIDER_W : 0;
}

// Width of the card grid: its widest row. A divider counts only in a full
// last row; in a shorter one it takes less than the card missing there.
/**
 * @param {LayoutDef[]} layouts
 * @param {number} cols
 * @param {number} cardW
 * @param {number} gap
 * @returns {number}
 */
function gridWidth(layouts, cols, cardW, gap) {
    return cols * (cardW + gap) - gap + (layouts.length % cols === 0 ? dividerRoom(layouts, cols, gap) : 0);
}

// Offset of a card within the card grid. The single source of card
// positions: drawing and hit-testing both use it, so they cannot disagree.
// A row narrower than the grid is centred.
/**
 * @param {LayoutDef[]} layouts
 * @param {number} index
 * @param {number} cols
 * @param {number} cardW
 * @param {number} cardH
 * @param {number} gap
 * @returns {{x: number, y: number}}
 */
function cardOrigin(layouts, index, cols, cardW, cardH, gap) {
    var row = Math.floor(index / cols);
    var inRow = Math.min(cols, layouts.length - row * cols);
    var divider = (row + 1) * cols >= layouts.length ? dividerRoom(layouts, cols, gap) : 0;
    var rowW = inRow * (cardW + gap) - gap + divider;
    return {
        x: Math.round((gridWidth(layouts, cols, cardW, gap) - rowW) / 2) + (index % cols) * (cardW + gap)
            + (index === layouts.length - 1 ? divider : 0),
        y: row * (cardH + gap)
    };
}

// A config number clamped to [lo, hi]. A non-numeric value (e.g. a typo
// written with kwriteconfig6) falls back to the default instead of turning
// the setting into NaN.
/**
 * @param {*} value
 * @param {number} fallback
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
function clampNumber(value, fallback, lo, hi) {
    var n = Number(value);
    if (!isFinite(n)) {
        n = fallback;
    }
    return Math.min(Math.max(n, lo), hi);
}

// Screen-area fractions of a card's zone: its own shape (a Meta+T tile), or
// its quick tile's given the current grid splits.
/**
 * @param {ZoneDef} zone
 * @param {number} hs
 * @param {number} vs
 * @returns {FracRect}
 */
function zoneFrac(zone, hs, vs) {
    return zone.frac || zoneRectFrac(zone.id, hs, vs);
}

// Screen-area fractions of a quick-tile zone given the current grid splits.
/**
 * @param {string} zoneId
 * @param {number} hs
 * @param {number} vs
 * @returns {FracRect}
 */
function zoneRectFrac(zoneId, hs, vs) {
    switch (zoneId) {
    case "left":        return { fx: 0,     fy: 0,     fw: hs,     fh: 1 };
    case "right":       return { fx: hs,    fy: 0,     fw: 1 - hs, fh: 1 };
    case "top":         return { fx: 0,     fy: 0,     fw: 1,      fh: vs };
    case "bottom":      return { fx: 0,     fy: vs,    fw: 1,      fh: 1 - vs };
    case "topLeft":     return { fx: 0,     fy: 0,     fw: hs,     fh: vs };
    case "topRight":    return { fx: hs,    fy: 0,     fw: 1 - hs, fh: vs };
    case "bottomLeft":  return { fx: 0,     fy: vs,    fw: hs,     fh: 1 - vs };
    case "bottomRight": return { fx: hs,    fy: vs,    fw: 1 - hs, fh: 1 - vs };
    default:            return { fx: 0,     fy: 0,     fw: 0,      fh: 0 };
    }
}

// KWin slot that applies a quick-tile zone; "" for any other.
/**
 * @param {string} zoneId
 * @returns {string}
 */
function zoneSlot(zoneId) {
    return ZONE_SLOTS[zoneId] || "";
}

// Screen-space rectangle of a zone's mini render on card `layoutIndex` of
// the shown cards `layouts`, laid out `cols` per row; (popupX, popupY) is
// the Selector's top-left without its frame compensation. The card is where
// the Selector draws it (cardOrigin).
/**
 * @param {LayoutDef[]} layouts
 * @param {number} layoutIndex
 * @param {string} zoneId
 * @param {number} cols
 * @param {number} popupX
 * @param {number} popupY
 * @param {number} cardW
 * @param {number} cardH
 * @param {number} gap
 * @param {number} pad
 * @param {number} hs
 * @param {number} vs
 * @returns {Rect}
 */
function zoneRectInPopup(layouts, layoutIndex, zoneId, cols, popupX, popupY, cardW, cardH, gap, pad, hs, vs) {
    var o = cardOrigin(layouts, layoutIndex, cols, cardW, cardH, gap);
    var zone = layouts[layoutIndex].zones.find(function (z) { return z.id === zoneId; });
    var f = zoneFrac(zone || { id: "" }, hs, vs);
    var cardX = popupX + pad + o.x;
    var cardY = popupY + pad + o.y;
    return {
        x: cardX + f.fx * cardW,
        y: cardY + f.fy * cardH,
        width: f.fw * cardW,
        height: f.fh * cardH
    };
}

// Zone id of one of KWin's quick tiles, from its relativeGeometry: which
// screen edges it touches identifies it (left touches left+top+bottom,
// topLeft only left+top, ...), independent of KWin's child order. "" for
// anything that is not a quick-tile shape.
/**
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @returns {string}
 */
function quickZoneFor(x, y, w, h) {
    var eps = 0.001;
    var l = x < eps;
    var t = y < eps;
    var r = x + w > 1 - eps;
    var b = y + h > 1 - eps;
    if (l && t && b && !r) return "left";
    if (r && t && b && !l) return "right";
    if (l && r && t && !b) return "top";
    if (l && r && b && !t) return "bottom";
    if (l && t && !r && !b) return "topLeft";
    if (r && t && !l && !b) return "topRight";
    if (l && b && !r && !t) return "bottomLeft";
    if (r && b && !l && !t) return "bottomRight";
    return "";
}

// KWin's eight quick tiles, keyed by zone id, reached through one
// quick-tiled window's tile, or null if that tile is not a quick tile.
// Scripts see the tile tree through the Q_PROPERTYs `parent` and `tiles`.
// The quick tiles are plain Tiles directly under the parentless
// QuickRootTile; custom (Meta+T) layout tiles are CustomTiles, the only
// tiles exposing `layoutDirection`, so they are rejected.
/**
 * @param {Tile | null | undefined} tile
 * @returns {Object<string, Tile | null> | null}
 */
function quickTilesOf(tile) {
    if (!tile || tile.layoutDirection !== undefined) return null;
    var root = tile.parent;
    if (!root || root.parent) return null;
    var kids = root.tiles;
    if (!kids || kids.length !== ZONE_IDS.length) return null;
    /** @type {Object<string, Tile | null>} */
    var tiles = {};
    for (var i = 0; i < kids.length; i++) {
        var g = kids[i] ? /** @type {Tile} */ (kids[i]).relativeGeometry : null;
        var id = g ? quickZoneFor(g.x, g.y, g.width, g.height) : "";
        if (id === "" || tiles[id]) return null;
        tiles[id] = kids[i];
    }
    return tiles;
}

// The card and zone under the given position, or null: cards in index
// order, each card's zones in its own order. The same zone id can be on
// several cards; the card says which one is lit. A skipped zone still covers
// what lies under it (floating Meta+T tiles).
/**
 * @param {LayoutDef[]} layouts
 * @param {number} cols
 * @param {number} posX
 * @param {number} posY
 * @param {number} popupX
 * @param {number} popupY
 * @param {number} cardW
 * @param {number} cardH
 * @param {number} gap
 * @param {number} pad
 * @param {number} hs
 * @param {number} vs
 * @param {string[]} [skip] zones never hit (size-aware zones: too small for the window)
 * @returns {ZoneHit | null}
 */
function hitTestZones(layouts, cols, posX, posY, popupX, popupY, cardW, cardH, gap, pad, hs, vs, skip) {
    for (var li = 0; li < layouts.length; li++) {
        var zones = layouts[li].zones;
        for (var zi = 0; zi < zones.length; zi++) {
            var r = zoneRectInPopup(layouts, li, zones[zi].id, cols, popupX, popupY, cardW, cardH, gap, pad, hs, vs);
            if (posX >= r.x && posX <= r.x + r.width && posY >= r.y && posY <= r.y + r.height) {
                return skip && skip.indexOf(zones[zi].id) >= 0 ? null : { layout: li, zone: zones[zi].id };
            }
        }
    }
    return null;
}

// How far the trigger band reaches sideways on a screen whose area starts
// at areaX and is areaWidth wide: the popup's width plus `margin` on each
// side, centred like the popup, and never beyond the area. Measured from
// the popup rather than as a share of the screen, so the band hugs the
// popup on any screen width, always contains it (its outer cards can never
// fall outside the band), and drags toward the top corners, where KWin
// quarter-tiles, leave it alone (unless popup + 2 * margin is about as wide
// as the screen, when the band is clamped to the whole area).
/**
 * @param {number} areaX
 * @param {number} areaWidth
 * @param {number} popupWidth
 * @param {number} margin
 * @returns {{left: number, right: number}}
 */
function bandSpan(areaX, areaWidth, popupWidth, margin) {
    var centre = areaX + areaWidth / 2;
    var half = popupWidth / 2 + margin;
    return {
        left: Math.max(areaX, centre - half),
        right: Math.min(areaX + areaWidth, centre + half)
    };
}

// Where the popup sits outside its resting position, for a popup of size
// popupW x popupH at x = popupX on the screen with full output geometry
// `screen` (`others`: the other outputs' geometries). The reveal slides the
// dialog in from above the screen's real top edge (retracted, then a peek
// sliver); that hides it only while nothing is drawn above that edge, and
// KWin paints a window on every output it overlaps. With another output
// directly above the popup's spot (stacked monitors: a "shared" top edge)
// there is no hidden room, so the dialog parks above every output and the
// peek stage is skipped (peek = retracted). The real top, not the
// MaximizeArea, is used so a retracted popup never covers a top panel.
// `clearance` keeps the retracted dialog that far above the edge too: the
// theme's shadow is drawn outside the window and would otherwise leave a
// faint line along the top of the screen below.
/**
 * @param {Rect} screen
 * @param {Rect[]} others
 * @param {number} popupX
 * @param {number} popupW
 * @param {number} popupH
 * @param {number} peekHeight
 * @param {number} clearance
 * @returns {{shared: boolean, retracted: number, peek: number}}
 */
function revealPositions(screen, others, popupX, popupW, popupH, peekHeight, clearance) {
    var shared = false;
    var top = screen.y;
    for (var i = 0; i < others.length; i++) {
        var r = others[i];
        top = Math.min(top, r.y);
        if (r.x < popupX + popupW && r.x + r.width > popupX &&
            r.y < screen.y && r.y + r.height > screen.y - popupH - clearance) {
            shared = true;
        }
    }
    var retracted = (shared ? top : screen.y) - popupH - clearance;
    return {
        shared: shared,
        retracted: retracted,
        peek: shared ? retracted : screen.y - popupH + peekHeight
    };
}

// Snap Assist: after a snap, the empty zones and the windows to offer for them.
// All pure; main.qml feeds in what KWin reports.

// The half facing a half, and the two quarters that make up each half.
/** @type {Object<string, string>} */
var OPPOSITE_HALF = { left: "right", right: "left", top: "bottom", bottom: "top" };

// KWin's MaximizeFull (Window.maximizeMode).
var MAXIMIZE_FULL = 3;

/** @type {Object<string, string[]>} */
var HALF_QUARTERS = {
    left: ["topLeft", "bottomLeft"],
    right: ["topRight", "bottomRight"],
    top: ["topLeft", "topRight"],
    bottom: ["bottomLeft", "bottomRight"]
};

// Whether two quick tiles share screen area. Judged on an even split: the
// topology of the eight tiles does not depend on where the split lines are.
/**
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function zonesOverlap(a, b) {
    if (ZONE_IDS.indexOf(a) < 0 || ZONE_IDS.indexOf(b) < 0) return false;
    var ra = zoneRectFrac(a, 0.5, 0.5);
    var rb = zoneRectFrac(b, 0.5, 0.5);
    return ra.fx < rb.fx + rb.fw && rb.fx < ra.fx + ra.fw &&
        ra.fy < rb.fy + rb.fh && rb.fy < ra.fy + ra.fh;
}

// Zone ids top to bottom, then left to right (stable for equal positions).
/**
 * @param {string[]} ids
 * @returns {string[]}
 */
function readingOrder(ids) {
    return ids.map(function (id, i) {
        var r = zoneRectFrac(id, 0.5, 0.5);
        return { id: id, i: i, x: r.fx, y: r.fy };
    }).sort(function (a, b) {
        return (a.y - b.y) || (a.x - b.x) || (a.i - b.i);
    }).map(function (e) { return e.id; });
}

// The empty zones to offer after a snap, in reading order. "card": the zones
// of the card the window was dropped on, minus any that overlap an occupied
// zone (topLayer leaves out the tiles that are no zone of the card). "kwin": the half or quarter KWin's own
// tiling used; a half offers the opposite half, or its quarters where that is
// partly taken. `occupied` includes `snapped`.
/**
 * @param {string} source "card" or "kwin"
 * @param {string} snapped
 * @param {string[]} cardZones
 * @param {string[]} occupied
 * @returns {string[]}
 */
function assistZones(source, snapped, cardZones, occupied) {
    if (ZONE_IDS.indexOf(snapped) < 0) return [];
    /** @param {string} z */
    var free = function (z) {
        if (ZONE_IDS.indexOf(z) < 0) return false;
        for (var i = 0; i < occupied.length; i++) {
            if (zonesOverlap(z, occupied[i])) return false;
        }
        return true;
    };
    /** @type {string[]} */
    var out;
    if (source === "card") {
        out = cardZones.filter(function (z) { return z !== snapped && free(z); });
    } else if (OPPOSITE_HALF[snapped]) {
        var opposite = OPPOSITE_HALF[snapped];
        out = free(opposite) ? [opposite] : HALF_QUARTERS[opposite].filter(free);
    } else {
        out = QUARTERS.filter(function (z) {
            return z !== snapped && free(z);
        });
    }
    return readingOrder(out);
}

// `tiled` (as for topLayer) without the windows hidden under a maximized or
// fullscreen one: those below the highest such window under the snapped one,
// on its screen and desktop. A window KWin has just tiled still reads
// maximized until its app confirms, so a maximized one with a tile hides
// nothing; a fullscreen one keeps its tile (XdgToplevelWindow::setFullScreen).
// The windows in `placed`, put there by the assist, always stay. `order` is
// Workspace.stackingOrder (bottom first).
/**
 * @param {{window: any, zone: string}[]} tiled
 * @param {AssistWindow[]} order
 * @param {{snapped: any, output: any, desktop: any, placed: any[]}} ctx
 * @returns {{window: any, zone: string}[]}
 */
function uncoveredTiled(tiled, order, ctx) {
    var cover = order.indexOf(ctx.snapped) - 1;
    for (; cover >= 0; cover--) {
        var w = order[cover];
        if (w && !w.deleted && w.normalWindow && !w.minimized &&
            (w.fullScreen || (w.maximizeMode === MAXIMIZE_FULL && !w.tile)) &&
            w.output === ctx.output && assistOnDesktop(w, ctx.desktop)) break;
    }
    return tiled.filter(function (t) {
        return order.indexOf(t.window) > cover || ctx.placed.indexOf(t.window) >= 0;
    });
}

// The visible top layer of layered quick tiling. `tiled` lists the other
// quick-tiled windows on that monitor and desktop (not minimized) with their
// zones, in stacking order from the top; the snapped zone counts as above
// them all. A window is kept when its zone overlaps no zone of a window above
// it, kept or not (a covered window still covers what lies below it).
// `cardZones`: the zones of the card the snapped window was dropped on, if
// any. That card asks for its own zones, so a window in a tile that is
// none of them isn't kept: they are offered over it, and it with them (it
// still covers what lies below it). The windows in `placed`, put there by the
// assist itself, are always kept: a swap can fill such a tile, and a
// keep-above window stays above one placed later.
// `zones`: the snapped zone and the kept windows' zones, for assistZones;
// `windows`: the kept windows, which are not offered.
/**
 * @param {string} snappedZone
 * @param {{window: any, zone: string}[]} tiled
 * @param {string[]} [cardZones]
 * @param {any[]} [placed]
 * @returns {{zones: string[], windows: any[]}}
 */
function topLayer(snappedZone, tiled, cardZones, placed) {
    var card = cardZones || [];
    var own = placed || [];
    var above = [snappedZone];
    var zones = [snappedZone];
    /** @type {any[]} */
    var windows = [];
    for (var i = 0; i < tiled.length; i++) {
        var zone = tiled[i].zone;
        var covered = above.some(function (z) { return zonesOverlap(z, zone); });
        var foreign = card.length > 0 && card.indexOf(zone) < 0;
        if (own.indexOf(tiled[i].window) >= 0 || (!covered && !foreign)) {
            windows.push(tiled[i].window);
            if (zones.indexOf(zone) < 0) zones.push(zone);
        }
        above.push(zone);
    }
    return { zones: zones, windows: windows };
}

// `windows` with those sitting in a quarter of `zone`, a half, first: they
// are what the user sees there, and a pick enlarges them to it, where any other
// would cover them. `seen`: the visible top layer (topLayer without a card).
/**
 * @template W
 * @param {W[]} windows
 * @param {string | undefined} zone
 * @param {{window: any, zone: string}[]} tiled
 * @param {any[]} seen
 * @returns {W[]}
 */
function sittersFirst(windows, zone, tiled, seen) {
    var quarters = (zone && HALF_QUARTERS[zone]) || [];
    /** @param {W} w */
    var sits = function (w) {
        return seen.indexOf(w) >= 0 && tiled.some(function (t) {
            return t.window === w && quarters.indexOf(t.zone) >= 0;
        });
    };
    return windows.filter(sits).concat(windows.filter(function (w) { return !sits(w); }));
}

// The swap offer. X left quick tile `from` and snapped into `to`, the same
// shape (two halves split the same way, or two quarters). Its partner is the
// window right under X, when that sits in exactly `to`: the first of `tiled`
// (as for topLayer, from the top of the stack) whose zone overlaps `to`. Not
// a keep-above window (it stays above X), and only while `from` is empty:
// no zone of `occupied` (topLayer's zones) overlaps it. null for none.
/**
 * @param {string} from
 * @param {string} to
 * @param {{window: AssistWindow, zone: string}[]} tiled
 * @param {string[]} occupied
 * @returns {AssistWindow | null}
 */
function swapPartner(from, to, tiled, occupied) {
    var sameShape = OPPOSITE_HALF[from] === to ||
        (from !== to && QUARTERS.indexOf(from) >= 0 && QUARTERS.indexOf(to) >= 0);
    if (!sameShape || occupied.some(function (z) { return zonesOverlap(z, from); })) return null;
    for (var i = 0; i < tiled.length; i++) {
        if (zonesOverlap(tiled[i].zone, to)) {
            return tiled[i].zone === to && !tiled[i].window.keepAbove ? tiled[i].window : null;
        }
    }
    return null;
}

// An offer with a swap partner (one of `windows`, else none): `from`, the
// zone X left, comes first and the zones overlapping it are left out, and
// the partner is the first window. Otherwise all as given.
/**
 * @template W
 * @param {string[]} zones
 * @param {W[]} windows
 * @param {string} from
 * @param {W | null} partner
 * @returns {{zones: string[], windows: W[], partner: W | null}}
 */
function swapFirst(zones, windows, from, partner) {
    if (!partner || windows.indexOf(partner) < 0) {
        return { zones: zones, windows: windows, partner: null };
    }
    var others = windows.filter(function (w) { return w !== partner; });
    others.unshift(partner);
    return {
        zones: [from].concat(zones.filter(function (z) { return !zonesOverlap(z, from); })),
        windows: others,
        partner: partner
    };
}

// Snap groups. The windows that count when deciding whether a snapped window
// is on top: on the trigger's output and desktop (all-desktops windows
// included), not minimized, normal, not keep-above, not skip-switcher, not
// ours. A transient counts as its main window (`transientFor`, followed to the
// top, at most 8 steps), once, at its highest position. `order` is
// Workspace.stackingOrder (bottom first); the result is top first.
/**
 * @param {AssistWindow[]} order
 * @param {{output: any, desktop: any, isOwn: function(any): boolean}} ctx
 * @returns {AssistWindow[]}
 */
function groupStack(order, ctx) {
    /** @type {AssistWindow[]} */
    var stack = [];
    for (var i = order.length - 1; i >= 0; i--) {
        var w = order[i];
        for (var depth = 0; w && w.transientFor && depth < 8; depth++) w = w.transientFor;
        if (!w || w.deleted || stack.indexOf(w) >= 0) continue;
        if (!w.normalWindow || w.minimized || w.keepAbove || w.skipSwitcher || ctx.isOwn(w)) continue;
        if (w.output !== ctx.output || !assistOnDesktop(w, ctx.desktop)) continue;
        stack.push(w);
    }
    return stack;
}

// The windows to raise behind a raised snapped window, lowest first so that
// raising them in turn keeps their order. `tiled`: the other quick-tiled
// windows on the monitor and desktop from the top of the stack, without the
// trigger, each with the group it was snapped into (0 or missing: none
// remembered). The trigger's group is `group`: its windows, wherever they are
// in the stack. With none remembered, the visible top layer of the windows
// like it (tiled before a login, or by another script).
/**
 * @param {string} triggerZone
 * @param {{window: AssistWindow, zone: string, group?: number}[]} tiled
 * @param {number} [group]
 * @returns {AssistWindow[]}
 */
function groupToRaise(triggerZone, tiled, group) {
    var id = group || 0;
    var own = tiled.filter(function (t) { return (t.group || 0) === id; });
    var windows = id ? own.map(function (t) { return t.window; }) : topLayer(triggerZone, own).windows.slice();
    return windows.reverse();
}

// The groups snapped side by side, newest first: `maker`, the window whose
// snap made it, in `tiles`, by window key, the tile each was in then, and the
// `desktop` those tiles are on.
/** @typedef {{id: number, maker: string, tiles: Object<string, any>, desktop?: any}} SnapGroup */

// Whether a group older than the one at `index` holds all of `keys`, in the
// same tiles.
/**
 * @param {SnapGroup[]} groups
 * @param {number} index
 * @param {string[]} keys
 * @returns {boolean}
 */
function inOlderGroup(groups, index, keys) {
    var tiles = groups[index].tiles;
    return groups.slice(index + 1).some(function (g) {
        return keys.every(function (key) { return g.tiles[key] === tiles[key]; });
    });
}

// Which group each window is in now, by window key: the newest standing one
// that has it in its tile (`tileOf`: each window's now). A group stands while
// its maker is in it. When the maker has gone, or is in a newer group, the
// others go back to the group they were in before, so a pair snapped over
// another leaves that one whole; with none that has them all, they stay.
/**
 * @param {SnapGroup[]} groups
 * @param {Object<string, any>} tileOf
 * @returns {Object<string, number>}
 */
function groupsNow(groups, tileOf) {
    /** @type {Object<string, number>} */
    var ids = {};
    groups.forEach(function (g, index) {
        var here = Object.keys(g.tiles).filter(function (key) {
            return !ids[key] && !!tileOf[key] && tileOf[key] === g.tiles[key];
        });
        if (here.indexOf(g.maker) >= 0 || (here.length > 1 && !inOlderGroup(groups, index, here))) {
            here.forEach(function (key) { ids[key] = g.id; });
        }
    });
    return ids;
}

// `groups` with a new one in front. A window seen beside an earlier snap and
// covered by this one, back with a partner that group lacks, is out of that
// group for good: else the two would split again once the new one's maker goes.
/**
 * @param {SnapGroup[]} groups
 * @param {SnapGroup} added
 * @param {Object<string, any>} tileOf
 * @returns {SnapGroup[]}
 */
function addGroup(groups, added, tileOf) {
    var all = [added].concat(groups);
    var ids = groupsNow(all, tileOf);
    var members = Object.keys(added.tiles);
    Object.keys(ids).forEach(function (key) {
        if (ids[key] === added.id) return;
        var mates = Object.keys(ids).filter(function (k) { return ids[k] === ids[key]; });
        for (var i = 1; i < all.length && all[i].id !== ids[key]; i++) {
            var tiles = all[i].tiles;
            if (members.some(function (k) { return tiles[k] === added.tiles[k]; })
                    && mates.some(function (k) { return !(k in tiles); })) {
                delete tiles[key];
            }
        }
    });
    return pruneGroups(all);
}

// `groups` less those whose maker is out for good and whose others are too
// few or together in an older one too.
/**
 * @param {SnapGroup[]} groups
 * @returns {SnapGroup[]}
 */
function pruneGroups(groups) {
    return groups.filter(function (g, index) {
        var keys = Object.keys(g.tiles);
        return g.maker in g.tiles || (keys.length > 1 && !inOlderGroup(groups, index, keys));
    });
}

// Whether a drag released at `x` is in KWin's edge tiling band, left or right
// (Window::checkQuickTilingMaximizationZones: 20 px inside the MaximizeArea).
/**
 * @param {number} x
 * @param {Rect} area
 * @returns {boolean}
 */
function atSideEdge(x, area) {
    return x <= area.x + 20 || x >= area.x + area.width - 20;
}

// Whether the group already sits on top: the trigger first, then exactly the
// members in any order.
/**
 * @param {AssistWindow[]} stack groupStack's result, top first
 * @param {AssistWindow} trigger
 * @param {AssistWindow[]} members
 * @returns {boolean}
 */
function isGroupInPlace(stack, trigger, members) {
    if (stack[0] !== trigger) return false;
    var next = stack.slice(1, 1 + members.length);
    return next.length === members.length && members.every(function (m) { return next.indexOf(m) >= 0; });
}

// A zone change not made by a drag drop: a keyboard quick-tile. Not the
// return to the zone the window was maximized from (`maximizedFrom`, "" for
// none): another script putting it back as it is restored (Window Geometry
// Restore) is a restore, not a snap.
/**
 * @param {string} prevZone
 * @param {string} newZone
 * @param {string} [maximizedFrom]
 * @returns {boolean}
 */
function isKeyboardSnap(prevZone, newZone, maximizedFrom) {
    return newZone !== "" && newZone !== prevZone && newZone !== (maximizedFrom || "");
}

// Whether `w` is on `desktop` (or on all of them); desktops by identity.
/**
 * @param {AssistWindow} w
 * @param {any} desktop
 * @returns {boolean}
 */
function assistOnDesktop(w, desktop) {
    return !!w.onAllDesktops || (!!w.desktops && w.desktops.indexOf(desktop) >= 0);
}

// Whether a window may be offered for an empty zone. `output` and the
// entries of `desktops` are compared by identity, like KWin hands them out.
// ctx.scope picks the places: 0 (default) this desktop on this screen, 1 any
// desktop on this screen, 2 every screen's own current desktop (desktopOf),
// 3 everything. Minimized windows only with ctx.includeMinimized. Never a
// closed window (`deleted`: KWin keeps it in the stacking order until its
// close animation ends), whose card would outlive it.
/**
 * @param {AssistWindow} w
 * @param {{output: any, desktop: any, snapped: any, occupied: any[], scope?: number,
 *     includeMinimized?: boolean, desktopOf?: function(any): any}} ctx
 * @returns {boolean}
 */
function isAssistCandidate(w, ctx) {
    if (!w || w === ctx.snapped || ctx.occupied.indexOf(w) >= 0 || !isTileable(w)) return false;
    if (w.minimized && !ctx.includeMinimized) return false;
    var scope = ctx.scope || 0;
    if (scope === 3) return true;
    if (scope === 1) return w.output === ctx.output;
    if (scope === 2) {
        var current = w.output === ctx.output || !ctx.desktopOf ? ctx.desktop : ctx.desktopOf(w.output);
        return assistOnDesktop(w, current);
    }
    return w.output === ctx.output && assistOnDesktop(w, ctx.desktop);
}

// A window Snap Assist may offer and auto swap may move, wherever it is: a
// live normal window that can be resized, not fullscreen, not skipping the
// taskbar or the switcher.
/**
 * @param {AssistWindow} w
 * @returns {boolean}
 */
function isTileable(w) {
    return !!w && !w.deleted && !!w.normalWindow && !!w.resizeable && !w.fullScreen &&
        !w.skipTaskbar && !w.skipSwitcher;
}

// The offered windows, those here (this screen, its current desktop, not
// minimized) first, the rest after; the given order (most recent first)
// kept inside each group.
/**
 * @param {AssistWindow[]} windows
 * @param {{output: any, desktop: any}} ctx
 * @returns {AssistWindow[]}
 */
function assistOrder(windows, ctx) {
    var here = [];
    var elsewhere = [];
    for (var i = 0; i < windows.length; i++) {
        var w = windows[i];
        if (w.output === ctx.output && !w.minimized && assistOnDesktop(w, ctx.desktop)) here.push(w);
        else elsewhere.push(w);
    }
    return here.concat(elsewhere);
}

// A monitor's make and model as KWin reads them from it (Output.manufacturer,
// .model), the brand left out when the model already starts with it (EDID
// names are often "DELL U2720Q"); "" when the monitor reports neither.
/**
 * @param {{manufacturer?: string, model?: string}} output
 * @returns {string}
 */
function makeModel(output) {
    var make = String(output.manufacturer || "").trim();
    var model = String(output.model || "").trim();
    var brand = make.split(/\s+/)[0].toLowerCase();
    if (brand && model.toLowerCase().indexOf(brand) === 0) return model;
    return (make + " " + model).trim();
}

// What a card calls the screen of a window on another one: its make and
// model, with the connector name (e.g. DP-2) added when another screen has
// the same make and model; the connector name alone when it reports neither.
/**
 * @param {{name?: string, manufacturer?: string, model?: string}} output
 * @param {any[]} [screens]
 * @returns {string}
 */
function screenLabel(output, screens) {
    var label = makeModel(output);
    if (!label) return output.name || "Other screen";
    var twins = (screens || []).filter(function (s) { return s !== output && makeModel(s) === label; });
    return twins.length > 0 && output.name ? label + " (" + output.name + ")" : label;
}

// The chips for a card: where the window comes from, in this order:
// "Minimized", its screen's name (screenLabel) when it is on another screen,
// then its desktop's name (not shown when it is on all desktops or on the
// desktop its screen shows now).
/**
 * @param {AssistWindow} w
 * @param {{output: any, desktop: any, desktopOf?: function(any): any, screens?: any[]}} ctx
 * @returns {string[]}
 */
function assistBadges(w, ctx) {
    /** @type {string[]} */
    var badges = [];
    if (w.minimized) badges.push("Minimized");
    var other = w.output !== ctx.output;
    if (other) badges.push(screenLabel(w.output, ctx.screens));
    var shown = other && ctx.desktopOf ? ctx.desktopOf(w.output) : ctx.desktop;
    if (!assistOnDesktop(w, shown) && w.desktops && w.desktops.length > 0) badges.push(w.desktops[0].name);
    return badges;
}

// The title of every Snap Assist window, followed by its zone id or "drag"
// (the copy following a dragged card): how main.qml finds its own windows
// among KWin's (and how tests/kwin finds them).
/** @type {string} */
var ASSIST_TITLE_PREFIX = "kde-snap-overlay assist ";

// Assist card sizes, in pixels.
/** @type {number} */
var ASSIST_PADDING = 24;
/** @type {number} */
var ASSIST_GAP = 16;
/** @type {number} */
var ASSIST_CARD_MAX_W = 320;
/** @type {number} */
var ASSIST_CARD_MIN_W = 160;
/** @type {number} */
var ASSIST_CAPTION_H = 40;
/** @type {number} */
var ASSIST_THUMB_RATIO = 0.625;

// The card grid for `count` windows in a zone of width x height: the largest
// uniform card (at most the maximum) with every card in view; at the minimum
// width, as many columns as fit and scrolling.
/**
 * @param {number} count
 * @param {number} width
 * @param {number} height
 * @returns {AssistGrid}
 */
function assistCardGrid(count, width, height) {
    if (count <= 0) return { cols: 0, rows: 0, cardW: 0, cardH: 0, scroll: false };
    var innerW = width - 2 * ASSIST_PADDING;
    var innerH = height - 2 * ASSIST_PADDING;
    /** @type {function(number): AssistGrid} */
    var gridFor = function (cardW) {
        var cols = Math.max(1, Math.min(count, Math.floor((innerW + ASSIST_GAP) / (cardW + ASSIST_GAP))));
        var rows = Math.ceil(count / cols);
        var cardH = Math.floor(cardW * ASSIST_THUMB_RATIO + ASSIST_CAPTION_H);
        return { cols: cols, rows: rows, cardW: cardW, cardH: cardH,
            scroll: cardW > innerW || rows * cardH + (rows - 1) * ASSIST_GAP > innerH };
    };
    var grid = gridFor(ASSIST_CARD_MAX_W);
    for (var w = ASSIST_CARD_MAX_W - 1; grid.scroll && w >= ASSIST_CARD_MIN_W; w--) grid = gridFor(w);
    return grid;
}

// The gap (px) Snap Assist leaves between neighbouring lit zones and
// between a lit zone and the edges of the tiling area.
/** @type {number} */
var ASSIST_ZONE_GAP = 8;

// A zone's rect as Snap Assist lights it, inside `area` (the quick-tile
// root's geometry, the monitor's work area): a side on the area's edge
// moves in by `gap`, a side inside the area by half of it (the left and top
// halves rounded down, the right and bottom ones up), so neighbours end up
// exactly `gap` apart and every zone `gap` from the edges. Whole pixels,
// also for KWin's fractional tile geometry.
/**
 * @param {Rect} rect
 * @param {Rect} area
 * @param {number} gap
 * @returns {Rect}
 */
function insetZoneRect(rect, area, gap) {
    var lead = Math.floor(gap / 2);
    var trail = gap - lead;
    /**
     * @param {number} a
     * @param {number} b
     */
    var onEdge = function (a, b) { return Math.abs(a - b) < 1; };
    var left = Math.round(rect.x) + (onEdge(rect.x, area.x) ? gap : lead);
    var top = Math.round(rect.y) + (onEdge(rect.y, area.y) ? gap : lead);
    var right = Math.round(rect.x + rect.width) -
        (onEdge(rect.x + rect.width, area.x + area.width) ? gap : trail);
    var bottom = Math.round(rect.y + rect.height) -
        (onEdge(rect.y + rect.height, area.y + area.height) ? gap : trail);
    return { x: left, y: top, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) };
}

// Whether two lists hold the same items in the same order, each pair
// compared by `same` (identity without it). Snap Assist assigns a list it
// worked out again only when it differs (main.qml refreshAssist).
/**
 * @template T
 * @param {T[]} a
 * @param {T[]} b
 * @param {function(T, T): boolean} [same]
 * @returns {boolean}
 */
function sameList(a, b, same) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
        if (same ? !same(a[i], b[i]) : a[i] !== b[i]) return false;
    }
    return true;
}

// Whether two of an offer's empty zones ({id, rect, lit}) are the same.
/**
 * @param {{id: string, rect: Rect, lit: Rect}} a
 * @param {{id: string, rect: Rect, lit: Rect}} b
 * @returns {boolean}
 */
function sameZone(a, b) {
    /**
     * @param {Rect} r
     * @param {Rect} s
     */
    var sameRect = function (r, s) {
        return r.x === s.x && r.y === s.y && r.width === s.width && r.height === s.height;
    };
    return a.id === b.id && sameRect(a.rect, b.rect) && sameRect(a.lit, b.lit);
}

// Size-aware zones (`sizeAwareZones`). KWin's Tile::manage never checks a
// window's minimum size, so a window tiled into a zone smaller than that
// keeps its size and spills over its neighbour (docs/kwin-notes.md).

// A window's smallest frame: its client's minimum (Window.minSize, in
// client coordinates) plus its decoration (frameGeometry minus
// clientGeometry; none for a window that draws its own). {0, 0}, which
// fits every zone, when KWin reports no minimum.
/**
 * @param {{minSize?: {width: number, height: number} | null,
 *     frameGeometry?: Rect | null, clientGeometry?: Rect | null} | null} w
 * @returns {{width: number, height: number}}
 */
function minFrameSize(w) {
    var min = w ? w.minSize : null;
    var mw = min ? Math.max(Number(min.width) || 0, 0) : 0;
    var mh = min ? Math.max(Number(min.height) || 0, 0) : 0;
    if (mw === 0 && mh === 0) return { width: 0, height: 0 };
    var f = w ? w.frameGeometry : null;
    var c = w ? w.clientGeometry : null;
    var dw = f && c ? Math.max((Number(f.width) || 0) - (Number(c.width) || 0), 0) : 0;
    var dh = f && c ? Math.max((Number(f.height) || 0) - (Number(c.height) || 0), 0) : 0;
    return { width: mw + dw, height: mh + dh };
}

// How far (px) a zone may be smaller than the window's minimum and still
// fit: tile geometry is fractional (a 1919 px wide work area splits into
// 959.5 px halves) and clients round.
/** @type {number} */
var FIT_TOLERANCE = 1;

// Whether a window whose smallest frame is `minFrame` fits `rect`, a
// zone's tile geometry (its quick tile's absoluteGeometry: quick tiles have
// no padding, so it is the frame KWin gives the window).
/**
 * @param {{width: number, height: number}} minFrame
 * @param {Rect} rect
 * @returns {boolean}
 */
function fitsZone(minFrame, rect) {
    return minFrame.width <= rect.width + FIT_TOLERANCE && minFrame.height <= rect.height + FIT_TOLERANCE;
}

// The ids of the zones ({id, rect}) a window whose smallest frame is
// `minFrame` does not fit, in the given order.
/**
 * @param {{width: number, height: number}} minFrame
 * @param {{id: string, rect: Rect}[]} zones
 * @returns {string[]}
 */
function unfitZones(minFrame, zones) {
    /** @type {string[]} */
    var unfit = [];
    for (var i = 0; i < zones.length; i++) {
        if (!fitsZone(minFrame, zones[i].rect)) unfit.push(zones[i].id);
    }
    return unfit;
}

// The chip on a Snap Assist card whose window does not fit the zone
// holding the cards (it may still be dragged onto a lit zone it fits).
/** @type {string} */
var UNFIT_CHIP = "Oversized";
