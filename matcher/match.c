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
#define BEST 5

static uint8_t image[MAX_PIXELS * 4];          /* RGBA frame from the camera */
static int8_t cards[MAX_CARDS * DIM];
static float norms[MAX_CARDS];
static int out_index[BEST];
static float out_score[BEST];

static float root(float x) { return __builtin_sqrtf(x); }

static int8_t clamp(float v) {
    return (int8_t)(v > 127 ? 127 : v < -127 ? -127 : v);
}

/* Average colour of one grid cell. Parts outside the image use the nearest edge pixel. */
static void cell(const uint8_t *px, int w, int h, float x0, float y0, float x1, float y1, float rgb[3]) {
    /* at most 4x4 samples per cell keeps this fast and is enough to average noise away */
    float sx = (x1 - x0) / 4, sy = (y1 - y0) / 4;
    int r = 0, g = 0, b = 0;
    for (int j = 0; j < 4; j++) {
        int y = (int)(y0 + (j + 0.5f) * sy);
        y = y < 0 ? 0 : y >= h ? h - 1 : y;
        for (int i = 0; i < 4; i++) {
            int x = (int)(x0 + (i + 0.5f) * sx);
            x = x < 0 ? 0 : x >= w ? w - 1 : x;
            const uint8_t *p = px + (y * w + x) * 4;
            r += p[0]; g += p[1]; b += p[2];
        }
    }
    rgb[0] = r / 16.0f; rgb[1] = g / 16.0f; rgb[2] = b / 16.0f;
}

/* Turns the card inside rectangle (x,y,cw,ch) into DIM numbers that ignore overall light level. */
void describe(const uint8_t *px, int w, int h, float x, float y, float cw, float ch, int8_t *out) {
    float luma[LUMA], sum = 0, sq = 0, rgb[3];
    for (int j = 0; j < LH; j++)
        for (int i = 0; i < LW; i++) {
            cell(px, w, h, x + cw * i / LW, y + ch * j / LH, x + cw * (i + 1) / LW, y + ch * (j + 1) / LH, rgb);
            float v = 0.299f * rgb[0] + 0.587f * rgb[1] + 0.114f * rgb[2];
            luma[j * LW + i] = v;
            sum += v; sq += v * v;
        }
    float mean = sum / LUMA, var = sq / LUMA - mean * mean;
    float gain = 48.0f / (root(var > 1 ? var : 1));
    for (int i = 0; i < LUMA; i++) out[i] = clamp((luma[i] - mean) * gain);

    float u[CW * CH], v[CW * CH], mu = 0, mv = 0;
    for (int j = 0; j < CH; j++)
        for (int i = 0; i < CW; i++) {
            cell(px, w, h, x + cw * i / CW, y + ch * j / CH, x + cw * (i + 1) / CW, y + ch * (j + 1) / CH, rgb);
            float total = rgb[0] + rgb[1] + rgb[2] + 30;
            int k = j * CW + i;
            u[k] = (rgb[0] - rgb[1]) / total;     /* ratios cancel brightness */
            v[k] = (rgb[2] - rgb[1]) / total;
            mu += u[k]; mv += v[k];
        }
    mu /= CW * CH; mv /= CW * CH;
    /* half of the average tint is removed, so warm indoor light matters less */
    for (int k = 0; k < CW * CH; k++) {
        out[LUMA + k] = clamp((u[k] - mu * 0.5f) * 220);
        out[LUMA + CW * CH + k] = clamp((v[k] - mv * 0.5f) * 220);
    }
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

/* The card should be at (x,y,cw,ch); it is rarely exact, so nearby sizes and positions are tried too.
   First a quick pass over every card, then a careful pass over the best SHORTLIST. */
void search(int n, int w, int h, float x, float y, float cw, float ch) {
    static const float quick_scale[3] = {0.90f, 1.0f, 1.09f};
    static const float quick_shift[5][2] = {{0, 0}, {-0.04f, 0}, {0.04f, 0}, {0, -0.04f}, {0, 0.04f}};
    static int8_t q[15][DIM];
    float qn[15];
    for (int s = 0; s < 3; s++)
        for (int t = 0; t < 5; t++) {
            int k = s * 5 + t;
            float nw = cw * quick_scale[s], nh = ch * quick_scale[s];
            describe(image, w, h, x + (cw - nw) / 2 + cw * quick_shift[t][0], y + (ch - nh) / 2 + ch * quick_shift[t][1], nw, nh, q[k]);
            float v = (float)dot(q[k], q[k]);
            qn[k] = root(v > 1 ? v : 1);
        }

    static int short_idx[SHORTLIST];
    static float short_score[SHORTLIST], fine[SHORTLIST];
    for (int i = 0; i < SHORTLIST; i++) { short_idx[i] = -1; short_score[i] = -2; }
    for (int c = 0; c < n; c++) {
        float best = -2;
        for (int k = 0; k < 15; k++) {
            float v = dot(q[k], cards + c * DIM) / (qn[k] * norms[c]);
            if (v > best) best = v;
        }
        keep(short_idx, short_score, SHORTLIST, c, best);
    }

    for (int i = 0; i < SHORTLIST; i++) fine[i] = short_score[i];
    static int8_t f[DIM];
    for (int s = 0; s < 8; s++)
        for (int a = -3; a <= 3; a++)
            for (int b = -3; b <= 3; b++) {
                float scale = 0.86f + 0.04f * s, nw = cw * scale, nh = ch * scale;
                describe(image, w, h, x + (cw - nw) / 2 + cw * 0.022f * a, y + (ch - nh) / 2 + ch * 0.022f * b, nw, nh, f);
                float v2 = (float)dot(f, f), fn = root(v2 > 1 ? v2 : 1);
                for (int i = 0; i < SHORTLIST && short_idx[i] >= 0; i++) {
                    float v = dot(f, cards + short_idx[i] * DIM) / (fn * norms[short_idx[i]]);
                    if (v > fine[i]) fine[i] = v;
                }
            }

    for (int i = 0; i < BEST; i++) { out_index[i] = -1; out_score[i] = -2; }
    for (int i = 0; i < SHORTLIST && short_idx[i] >= 0; i++) keep(out_index, out_score, BEST, short_idx[i], fine[i]);
}
