/* Card picture matching. Built twice from this one file:
   - natively (gcc) by tools/build_index.py to describe every card picture,
   - to WebAssembly (clang) for the phone to find the card in front of the camera.
   No C library is used, so the WebAssembly build needs nothing else. */
#include <stdint.h>

#define LW 16              /* brightness grid */
#define LH 22
#define CW 6               /* colour grid */
#define CH 8
#define LUMA (LW * LH)
#define DIM (LUMA + 2 * CW * CH)
#define MAX_CARDS 30000
#define MAX_PIXELS (480 * 672)
#define SHORTLIST 200
#define NONE (-128)
static char hidden[16 * 22];
#define BEST 5

static uint8_t image[MAX_PIXELS * 4];          /* RGBA frame from the camera */
static int8_t cards[MAX_CARDS * DIM];
static float norms[MAX_CARDS];
static int out_index[BEST];
static float out_score[BEST];

/* Glare: in camera frames, pixels burnt out to white carry no picture, so they are left out. */
int mask_glare = 1;
static int skipping;                           /* on only while looking at a camera frame */
int blown = 248;
#define BLOWN blown

static float root(float x) { return __builtin_sqrtf(x); }

static int8_t clamp(float v) {
    return (int8_t)(v > 127 ? 127 : v < -127 ? -127 : v);
}

/* Average colour of one grid cell. Parts outside the image use the nearest edge pixel.
   Returns 0 if glare covers the whole cell. */
static int cell(const uint8_t *px, int w, int h, float x0, float y0, float x1, float y1, float rgb[3]) {
    /* at most 4x4 samples per cell keeps this fast and is enough to average noise away */
    float sx = (x1 - x0) / 4, sy = (y1 - y0) / 4;
    int r = 0, g = 0, b = 0, n = 0;
    for (int j = 0; j < 4; j++) {
        int y = (int)(y0 + (j + 0.5f) * sy);
        y = y < 0 ? 0 : y >= h ? h - 1 : y;
        for (int i = 0; i < 4; i++) {
            int x = (int)(x0 + (i + 0.5f) * sx);
            x = x < 0 ? 0 : x >= w ? w - 1 : x;
            const uint8_t *p = px + (y * w + x) * 4;
            if (skipping && p[0] >= BLOWN && p[1] >= BLOWN && p[2] >= BLOWN) continue;
            r += p[0]; g += p[1]; b += p[2]; n++;
        }
    }
    float d = n ? n : 1;
    rgb[0] = r / d; rgb[1] = g / d; rgb[2] = b / d;
    return n;
}

/* Turns the card inside rectangle (x,y,cw,ch) into DIM numbers that ignore overall light level. */
void describe(const uint8_t *px, int w, int h, float x, float y, float cw, float ch, int8_t *out) {
    float luma[LUMA], sum = 0, sq = 0, rgb[3];
    char lit[LUMA], tint[CW * CH];             /* cells that still show the picture */
    int n = 0;
    for (int j = 0; j < LH; j++)
        for (int i = 0; i < LW; i++) {
            int k = j * LW + i;
            lit[k] = cell(px, w, h, x + cw * i / LW, y + ch * j / LH, x + cw * (i + 1) / LW, y + ch * (j + 1) / LH, rgb) > 0;
            float v = 0.299f * rgb[0] + 0.587f * rgb[1] + 0.114f * rgb[2];
            luma[k] = v;
            if (lit[k]) { sum += v; sq += v * v; n++; }
        }
    float mean = sum / (n ? n : 1), var = sq / (n ? n : 1) - mean * mean;
    float gain = 48.0f / (root(var > 1 ? var : 1));
    for (int i = 0; i < LUMA; i++) out[i] = lit[i] ? clamp((luma[i] - mean) * gain) : (skipping ? NONE : 0);

    float u[CW * CH], v[CW * CH], mu = 0, mv = 0;
    int m = 0;
    for (int j = 0; j < CH; j++)
        for (int i = 0; i < CW; i++) {
            int k = j * CW + i;
            tint[k] = cell(px, w, h, x + cw * i / CW, y + ch * j / CH, x + cw * (i + 1) / CW, y + ch * (j + 1) / CH, rgb) > 0;
            float total = rgb[0] + rgb[1] + rgb[2] + 30;
            u[k] = (rgb[0] - rgb[1]) / total;     /* ratios cancel brightness */
            v[k] = (rgb[2] - rgb[1]) / total;
            if (tint[k]) { mu += u[k]; mv += v[k]; m++; }
        }
    mu /= m ? m : 1; mv /= m ? m : 1;
    /* half of the average tint is removed, so warm indoor light matters less */
    for (int k = 0; k < CW * CH; k++) {
        out[LUMA + k] = tint[k] ? clamp((u[k] - mu * 0.5f) * 220) : 0;
        out[LUMA + CW * CH + k] = tint[k] ? clamp((v[k] - mv * 0.5f) * 220) : 0;
    }
}

/* A torch or a lamp makes one part of the card brighter than the rest. Comparing each brightness cell
   with its neighbourhood instead of the whole card removes that. Done to both sides before comparing,
   so the stored index does not have to be rebuilt. */
int flat_radius = 2;
int colour_percent = 100;

static void flatten(int8_t *d) {
    int8_t was[LUMA];
    for (int i = 0; i < LUMA; i++) { was[i] = d[i]; hidden[i] = d[i] == NONE; }
    for (int y = 0; y < LH; y++)
        for (int x = 0; x < LW; x++) {
            int k = y * LW + x;
            if (hidden[k]) { d[k] = 0; continue; }
            if (!flat_radius) continue;
            int sum = 0, n = 0;
            for (int j = y - flat_radius; j <= y + flat_radius; j++)
                for (int i = x - flat_radius; i <= x + flat_radius; i++)
                    if (i >= 0 && i < LW && j >= 0 && j < LH && !hidden[j * LW + i]) { sum += was[j * LW + i]; n++; }
            d[k] = clamp((was[k] - (float)sum / n) * 1.6f);
        }
    if (colour_percent != 100)
        for (int i = LUMA; i < DIM; i++) d[i] = (int8_t)(d[i] * colour_percent / 100);
}

static int dot(const int8_t *a, const int8_t *b) {
    int s = 0;
    for (int i = 0; i < DIM; i++) s += a[i] * b[i];
    return s;
}

uint8_t *image_buffer(void) { return image; }
int8_t *card_buffer(void) { return cards; }
int *index_buffer(void) { return out_index; }
float *score_buffer(void) { return out_score; }
int dim(void) { return DIM; }
int max_cards(void) { return MAX_CARDS; }

void prepare(int n) {
    for (int i = 0; i < n; i++) {
        flatten(cards + i * DIM);
        float s = (float)dot(cards + i * DIM, cards + i * DIM);
        norms[i] = root(s > 1 ? s : 1);
    }
}

/* Keeps the k highest scores, best first. */
static void keep(int *idx, float *score, int k, int i, float s) {
    if (s <= score[k - 1]) return;
    int p = k - 1;
    for (; p > 0 && score[p - 1] < s; p--) { score[p] = score[p - 1]; idx[p] = idx[p - 1]; }
    score[p] = s; idx[p] = i;
}

/* Glare or a torch hides part of a card. So the few best candidates are compared again piece by piece,
   each piece levelled on its own, and the worst pieces are left out. */
int tiles_x = 4, tiles_y = 5, keep_percent = 70, mix_percent = 50;
#define RECHECK 100
int recheck = 30;

static float piece(const int8_t *a, const int8_t *b, int gw, int x0, int x1, int y0, int y1) {
    int n = 0, sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
    for (int y = y0; y < y1; y++)
        for (int x = x0; x < x1; x++) {
            if (hidden[y * gw + x]) continue;
            int p = a[y * gw + x], q = b[y * gw + x];
            n++; sa += p; sb += q; aa += p * p; bb += q * q; ab += p * q;
        }
    if (n < 6) return 0;
    float va = aa - (float)sa * sa / n, vb = bb - (float)sb * sb / n;
    if (va < n * 16.0f || vb < n * 16.0f) return 0;       /* flat or burnt out: tells nothing */
    return (ab - (float)sa * sb / n) / root(va * vb);
}

/* A reverse holo shines everywhere except the picture, so the picture is also compared on its own.
   The window below is where it sits on a card. The worst of its six pieces is left out. */
int art_percent = 0;
static float by_art(const int8_t *a, const int8_t *b) {
    int x0 = LW * 8 / 100, x1 = LW * 92 / 100, y0 = LH * 11 / 100, y1 = LH * 47 / 100;
    float sum = 0, worst = 2;
    for (int j = 0; j < 2; j++)
        for (int i = 0; i < 3; i++) {
            float c = piece(a, b, LW, x0 + (x1 - x0) * i / 3, x0 + (x1 - x0) * (i + 1) / 3, y0 + (y1 - y0) * j / 2, y0 + (y1 - y0) * (j + 1) / 2);
            sum += c;
            if (c < worst) worst = c;
        }
    return (sum - worst) / 5;
}

static float by_pieces(const int8_t *a, const int8_t *b) {
    float v[48];
    int n = 0;
    for (int j = 0; j < tiles_y; j++)
        for (int i = 0; i < tiles_x; i++) {
            float c = piece(a, b, LW, LW * i / tiles_x, LW * (i + 1) / tiles_x, LH * j / tiles_y, LH * (j + 1) / tiles_y);
            int p = n++;
            for (; p > 0 && v[p - 1] < c; p--) v[p] = v[p - 1];
            v[p] = c;
        }
    int kept = n * keep_percent / 100;
    if (kept < 1) kept = 1;
    float sum = 0;
    for (int i = 0; i < kept; i++) sum += v[i];
    return sum / kept;
}

/* How hard one look tries. Fewer tries make every scan quicker; these keep the accuracy of trying them all. */
int quick_tries = 15, fine_scales = 8, fine_reach = 3, shortlist = 200;
float scale_from = 0.86f, scale_step = 0.04f, shift_step = 0.022f;
void set_effort(int thorough) {
    quick_tries = thorough ? 15 : 7; fine_scales = thorough ? 8 : 6; fine_reach = thorough ? 3 : 2;
    shortlist = thorough ? 200 : 100; recheck = thorough ? 30 : 14;
    scale_from = thorough ? 0.86f : 0.88f; scale_step = thorough ? 0.04f : 0.045f; shift_step = thorough ? 0.022f : 0.03f;
}

/* The card should be at (x,y,cw,ch); it is rarely exact, so nearby sizes and positions are tried too.
   First a quick pass over every card, then a careful pass over the best SHORTLIST. */
void search(int n, int w, int h, float x, float y, float cw, float ch) {
    skipping = mask_glare;
    static const float quick_scale[3] = {0.90f, 1.0f, 1.09f};
    static const float quick_shift[5][2] = {{0, 0}, {-0.04f, 0}, {0.04f, 0}, {0, -0.04f}, {0, 0.04f}};
    static int8_t q[15][DIM];
    float qn[15];
    int queries = 0;
    for (int s = 0; s < 3; s++)
        for (int t = 0; t < 5; t++) {
            /* with fewer tries: every shift at the expected size, the other two sizes centred */
            if (quick_tries < 15 && s != 1 && t != 0) continue;
            int k = queries++;
            float nw = cw * quick_scale[s], nh = ch * quick_scale[s];
            describe(image, w, h, x + (cw - nw) / 2 + cw * quick_shift[t][0], y + (ch - nh) / 2 + ch * quick_shift[t][1], nw, nh, q[k]);
            flatten(q[k]);
            float v = (float)dot(q[k], q[k]);
            qn[k] = root(v > 1 ? v : 1);
        }

    static int short_idx[SHORTLIST];
    static float short_score[SHORTLIST], fine[SHORTLIST];
    for (int i = 0; i < SHORTLIST; i++) { short_idx[i] = -1; short_score[i] = -2; }
    for (int c = 0; c < n; c++) {
        float best = -2;
        for (int k = 0; k < queries; k++) {
            float v = dot(q[k], cards + c * DIM) / (qn[k] * norms[c]);
            if (v > best) best = v;
        }
        keep(short_idx, short_score, shortlist, c, best);
    }

    static float at_scale[SHORTLIST], at_x[SHORTLIST], at_y[SHORTLIST];
    for (int i = 0; i < SHORTLIST; i++) { fine[i] = short_score[i]; at_scale[i] = 1; at_x[i] = at_y[i] = 0; }
    static int8_t f[DIM];
    for (int s = 0; s < fine_scales; s++)
        for (int a = -fine_reach; a <= fine_reach; a++)
            for (int b = -fine_reach; b <= fine_reach; b++) {
                float scale = scale_from + scale_step * s, nw = cw * scale, nh = ch * scale;
                describe(image, w, h, x + (cw - nw) / 2 + cw * shift_step * a, y + (ch - nh) / 2 + ch * shift_step * b, nw, nh, f);
                flatten(f);
                float v2 = (float)dot(f, f), fn = root(v2 > 1 ? v2 : 1);
                for (int i = 0; i < SHORTLIST && short_idx[i] >= 0; i++) {
                    float v = dot(f, cards + short_idx[i] * DIM) / (fn * norms[short_idx[i]]);
                    if (v > fine[i]) { fine[i] = v; at_scale[i] = scale; at_x[i] = shift_step * a; at_y[i] = shift_step * b; }
                }
            }

    if (mix_percent) {
        static int top[RECHECK];
        static float high[RECHECK];
        for (int i = 0; i < recheck; i++) { top[i] = -1; high[i] = -2; }
        for (int i = 0; i < SHORTLIST && short_idx[i] >= 0; i++) keep(top, high, recheck, i, fine[i]);
        float mix = mix_percent / 100.0f;
        for (int t = 0; t < recheck && top[t] >= 0; t++) {
            int i = top[t];
            float best = -2, art = -2;
            for (int s = -1; s <= 1; s++)
                for (int a = -1; a <= 1; a++)
                    for (int b = -1; b <= 1; b++) {
                        float scale = at_scale[i] + 0.02f * s, nw = cw * scale, nh = ch * scale;
                        describe(image, w, h, x + (cw - nw) / 2 + cw * (at_x[i] + 0.011f * a), y + (ch - nh) / 2 + ch * (at_y[i] + 0.011f * b), nw, nh, f);
                        flatten(f);
                        float v = by_pieces(f, cards + short_idx[i] * DIM);
                        if (v > best) best = v;
                        if (art_percent) { float u = by_art(f, cards + short_idx[i] * DIM); if (u > art) art = u; }
                    }
            fine[i] = mix * best + (1 - mix) * high[t];
            if (art_percent && art * art_percent / 100 > fine[i]) fine[i] = art * art_percent / 100;
        }
        /* cards that were not rechecked must not overtake the rechecked ones */
        float floor = 2;
        for (int t = 0; t < recheck && top[t] >= 0; t++) if (fine[top[t]] < floor) floor = fine[top[t]];
        for (int i = 0; i < SHORTLIST && short_idx[i] >= 0; i++) {
            int checked = 0;
            for (int t = 0; t < recheck; t++) if (top[t] == i) checked = 1;
            if (!checked && fine[i] >= floor) fine[i] = floor - 0.001f;
        }
    }

    skipping = 0;
    for (int i = 0; i < BEST; i++) { out_index[i] = -1; out_score[i] = -2; }
    for (int i = 0; i < SHORTLIST && short_idx[i] >= 0; i++) keep(out_index, out_score, BEST, short_idx[i], fine[i]);
}

/* ---- finding the card in the frame ---- */
#define FOUND 3
static float ex[MAX_PIXELS], ey[MAX_PIXELS];   /* running totals of edge strength, down columns and along rows */
static float boxes[FOUND * 5];                 /* x, y, width, height, strength */
float *box_buffer(void) { return boxes; }

static float fabsf_(float v) { return v < 0 ? -v : v; }

/* Looks for upright card-shaped outlines and leaves the FOUND strongest, different ones in boxes. */
int locate(int w, int h) {
    static float gray[MAX_PIXELS];
    for (int i = 0; i < w * h; i++) gray[i] = 0.299f * image[i * 4] + 0.587f * image[i * 4 + 1] + 0.114f * image[i * 4 + 2];
    /* ex: vertical edges (card sides), summed from the top. ey: horizontal edges, summed from the left.
       Strong edges are capped, so one very bright line cannot make up for a missing side. */
    for (int y = 0; y < h; y++) {
        float run = 0;
        for (int x = 0; x < w; x++) {
            int i = y * w + x;
            float dx = 0, dy = 0;
            if (x > 0 && x < w - 1) dx = fabsf_(gray[i + 1] - gray[i - 1]);
            if (y > 0 && y < h - 1) dy = fabsf_(gray[i + w] - gray[i - w]);
            if (dx > 40) dx = 40;
            if (dy > 40) dy = 40;
            /* a slightly tilted side still counts if the edge is a few pixels off */
            ex[i] = dx; run += dy; ey[i] = run;
        }
    }
    static float wide[MAX_PIXELS];
    for (int y = 0; y < h; y++)
        for (int x = 0; x < w; x++) {
            float m = 0;
            for (int d = -3; d <= 3; d++)
                if (x + d >= 0 && x + d < w && ex[y * w + x + d] > m) m = ex[y * w + x + d];
            wide[y * w + x] = m + (y ? wide[(y - 1) * w + x] : 0);
        }
    static float tall[MAX_PIXELS];
    for (int x = 0; x < w; x++) {
        for (int y = 0; y < h; y++) {
            float m = 0;
            for (int d = -3; d <= 3; d++) {
                if (y + d < 0 || y + d >= h) continue;
                int i = (y + d) * w + x;
                float dy = ey[i] - (x ? ey[i - 1] : 0);
                if (dy > m) m = dy;
            }
            tall[y * w + x] = m + (x ? tall[y * w + x - 1] : 0);
        }
    }
    for (int k = 0; k < FOUND; k++) boxes[k * 5 + 4] = 0;
    for (float bw = w * 0.26f; bw <= w * 0.97f; bw *= 1.06f) {
        float bh = bw * 88 / 63;
        int cw = (int)bw, ch = (int)bh;
        if (ch >= h - 2) break;
        for (int y = 1; y + ch < h - 1; y += 4)
            for (int x = 1; x + cw < w - 1; x += 4) {
                /* corners are round, so each side is measured without its ends */
                int mx = cw / 12, my = ch / 12;
                float left = (wide[(y + ch - my) * w + x] - wide[(y + my) * w + x]) / (ch - 2 * my);
                float right = (wide[(y + ch - my) * w + x + cw] - wide[(y + my) * w + x + cw]) / (ch - 2 * my);
                float top = (tall[y * w + x + cw - mx] - tall[y * w + x + mx]) / (cw - 2 * mx);
                float bottom = (tall[(y + ch) * w + x + cw - mx] - tall[(y + ch) * w + x + mx]) / (cw - 2 * mx);
                float weakest = left < right ? left : right;
                if (top < weakest) weakest = top;
                if (bottom < weakest) weakest = bottom;
                float s = (left + right + top + bottom) / 4 * 0.5f + weakest * 0.5f;
                s *= 0.75f + 0.25f * bw / w;       /* prefer the outer border over frames inside the card */
                if (s <= boxes[(FOUND - 1) * 5 + 4]) continue;
                /* replace a nearby box, or the weakest one */
                int at = FOUND - 1;
                for (int k = 0; k < FOUND; k++) {
                    float *b = boxes + k * 5;
                    if (b[4] > 0 && fabsf_(b[0] - x) < b[2] * 0.2f && fabsf_(b[1] - y) < b[3] * 0.2f && fabsf_(b[2] - cw) < b[2] * 0.3f) { at = k; break; }
                }
                if (s <= boxes[at * 5 + 4]) continue;
                for (; at > 0 && boxes[(at - 1) * 5 + 4] < s; at--)
                    for (int j = 0; j < 5; j++) boxes[at * 5 + j] = boxes[(at - 1) * 5 + j];
                boxes[at * 5] = x; boxes[at * 5 + 1] = y; boxes[at * 5 + 2] = cw; boxes[at * 5 + 3] = ch; boxes[at * 5 + 4] = s;
            }
    }
    int count = 0;
    while (count < FOUND && boxes[count * 5 + 4] > 6) count++;
    return count;
}

/* Is there really a card there? A card has four straight, unbroken sides; fingers and tables do not.
   Returns the share of points along the weakest side that sit on a sharp edge, 0 to 1.
   Uses the frame last given to locate(). */
float solid(int w, int h, float x, float y, float cw, float ch) {
    float weakest = 1;
    for (int side = 0; side < 4; side++) {
        int upright = side < 2, hits = 0;
        for (int i = 0; i < 24; i++) {
            float along = 0.1f + 0.8f * i / 23;
            int px = (int)(upright ? x + (side ? cw : 0) : x + cw * along);
            int py = (int)(upright ? y + ch * along : y + (side == 3 ? ch : 0));
            for (int d = -4; d <= 4; d++) {
                int qx = upright ? px + d : px, qy = upright ? py : py + d;
                if (qx < 1 || qy < 1 || qx >= w - 1 || qy >= h - 1) continue;
                const uint8_t *a = image + (qy * w + qx - (upright ? 1 : w)) * 4;
                const uint8_t *b = image + (qy * w + qx + (upright ? 1 : w)) * 4;
                float step = fabsf_(0.299f * (a[0] - b[0]) + 0.587f * (a[1] - b[1]) + 0.114f * (a[2] - b[2]));
                if (step > 14) { hits++; break; }
            }
        }
        if (hits / 24.0f < weakest) weakest = hits / 24.0f;
    }
    return weakest;
}

/* ---- Cards held sideways, upside down or on a slant -------------------------------------------
   The camera frame goes into `raw`. lean() measures how far the straight edges in it are tilted,
   and turn() writes an upright copy into `image`, where locate() and search() read it. */
static uint8_t raw[MAX_PIXELS * 4];

uint8_t *raw_buffer(void) { return raw; }

static float arc(float y, float x) {             /* atan2 in degrees, without the C library */
    float ax = x < 0 ? -x : x, ay = y < 0 ? -y : y;
    if (ax + ay == 0) return 0;
    float r = ax > ay ? ay / ax : ax / ay;
    float a = r * (45.0f + (1 - r) * (14.02f + 3.79f * r));
    if (ay > ax) a = 90 - a;
    if (x < 0) a = 180 - a;
    return y < 0 ? -a : a;
}

/* Degrees between -45 and 45 by which most edges are turned away from upright and level. Every edge
   votes with four times its angle, so all four sides of a card agree. */
float lean(int w, int h) {
    float cs = 0, sn = 0;
    for (int y = 1; y < h - 1; y += 2)
        for (int x = 1; x < w - 1; x += 2) {
            const uint8_t *p = raw + (y * w + x) * 4;
            float gx = (float)(p[4] - p[-4]) * 0.299f + (float)(p[5] - p[-3]) * 0.587f + (float)(p[6] - p[-2]) * 0.114f;
            float gy = (float)(p[w * 4] - p[-w * 4]) * 0.299f + (float)(p[w * 4 + 1] - p[-w * 4 + 1]) * 0.587f
                     + (float)(p[w * 4 + 2] - p[-w * 4 + 2]) * 0.114f;
            float m = gx * gx + gy * gy;
            if (m < 900) continue;
            float c2 = (gx * gx - gy * gy) / m, s2 = 2 * gx * gy / m;
            float weight = m > 10000 ? 10000 : m;
            cs += weight * (c2 * c2 - s2 * s2);
            sn += weight * (2 * c2 * s2);
        }
    return arc(sn, cs) / 4;
}

/* Upright copy of `raw` (w by h): `quarter` right angles plus `fine` degrees (-52 to 52). With an odd
   number of quarters the copy is h wide and w high, so nothing is cut off. */
void turn(int w, int h, int quarter, float fine) {
    float a = fine * 0.0174533f, a2 = a * a;
    float s = a * (1 - a2 / 6 * (1 - a2 / 20)), c = 1 - a2 / 2 * (1 - a2 / 12 * (1 - a2 / 30));
    for (int q = 0; q < (quarter & 3); q++) { float t = c; c = -s; s = t; }
    int ow = quarter & 1 ? h : w, oh = quarter & 1 ? w : h;
    for (int y = 0; y < oh; y++)
        for (int x = 0; x < ow; x++) {
            float dx = x + 0.5f - ow * 0.5f, dy = y + 0.5f - oh * 0.5f;
            float fx = w * 0.5f + dx * c - dy * s - 0.5f, fy = h * 0.5f + dx * s + dy * c - 0.5f;
            fx = fx < 0 ? 0 : fx > w - 1.001f ? w - 1.001f : fx;
            fy = fy < 0 ? 0 : fy > h - 1.001f ? h - 1.001f : fy;
            int ix = (int)fx, iy = (int)fy;
            float tx = fx - ix, ty = fy - iy;
            const uint8_t *p = raw + (iy * w + ix) * 4;
            uint8_t *o = image + (y * ow + x) * 4;
            for (int k = 0; k < 3; k++) {
                float top = p[k] + (p[k + 4] - p[k]) * tx;
                float low = p[w * 4 + k] + (p[w * 4 + k + 4] - p[w * 4 + k]) * tx;
                o[k] = (uint8_t)(top + (low - top) * ty + 0.5f);
            }
            o[3] = 255;
        }
}
