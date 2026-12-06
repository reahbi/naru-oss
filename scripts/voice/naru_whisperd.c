/*
 * naru_whisperd — whisper.cpp with the model kept in memory, for the naru voice wrapper.
 *
 * Reads the model once, then answers requests on stdin/stdout, one at a time:
 *   request : u32 lang_len, lang, u32 prompt_len, prompt, u32 n_samples, int16 PCM (16 kHz mono)
 *   response: i32 status (0 ok), u32 text_len, text (segments, one per line), u32 encode+decode ms
 * (all integers little-endian). Logs go to stderr.
 *
 * Every request gets a fresh whisper_state, so the result is the same as one whisper-cli
 * run: whisper.cpp seeds the first decoder's sampler only when a state is made, and the
 * temperature fallback samples from it — a state kept across requests (whisper-server)
 * makes hard clips come out differently depending on what came before.
 * Decoding follows whisper-cli 1.9.1 defaults (examples/cli/cli.cpp): beam 5, best-of 5,
 * temperature 0 + 0.2 fallback steps, no timestamps, no context, flash attention, GPU.
 *
 * Build (scripts/naru-voice-launchd.sh does this):
 *   W=$(brew --prefix whisper-cpp); G=$(brew --prefix ggml)
 *   clang -O2 -o naru-whisperd naru_whisperd.c -I$W/include -I$G/include -L$W/lib -L$G/lib \
 *         -lwhisper -lggml -Wl,-rpath,$W/lib -Wl,-rpath,$G/lib
 * Usage: naru-whisperd <model.bin> [threads]
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "ggml-backend.h"
#include "whisper.h"

static int read_all(void *buf, size_t n) {
    size_t got = 0;
    while (got < n) {
        size_t r = fread((char *)buf + got, 1, n - got, stdin);
        if (r == 0) return 0;
        got += r;
    }
    return 1;
}

static int read_u32(uint32_t *v) { return read_all(v, 4); }

static char *read_str(void) {
    uint32_t n;
    if (!read_u32(&n) || n > (1u << 20)) return NULL;
    char *s = malloc(n + 1);
    if (!s || (n && !read_all(s, n))) { free(s); return NULL; }
    s[n] = 0;
    return s;
}

static void quiet(enum ggml_log_level level, const char *text, void *user) {
    (void)user;
    if (level >= GGML_LOG_LEVEL_WARN) fputs(text, stderr);
}

static double now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
}

static void reply(int32_t status, const char *text, uint32_t ms) {
    uint32_t n = (uint32_t)strlen(text);
    fwrite(&status, 4, 1, stdout);
    fwrite(&n, 4, 1, stdout);
    fwrite(text, 1, n, stdout);
    fwrite(&ms, 4, 1, stdout);
    fflush(stdout);
}

int main(int argc, char **argv) {
    if (argc < 2) { fprintf(stderr, "usage: %s model.bin [threads]\n", argv[0]); return 2; }
    int threads = argc > 2 ? atoi(argv[2]) : 8;
    whisper_log_set(quiet, NULL);
    ggml_backend_load_all();  /* Metal/BLAS/CPU are plugins in Homebrew ggml, as whisper-cli does */

    struct whisper_context_params cparams = whisper_context_default_params();
    cparams.use_gpu = true;
    cparams.flash_attn = true;
    struct whisper_context *ctx = whisper_init_from_file_with_params_no_state(argv[1], cparams);
    if (!ctx) { fprintf(stderr, "naru-whisperd: failed to load %s\n", argv[1]); return 1; }
    fprintf(stderr, "naru-whisperd: ready\n");
    reply(0, "ready", 0);

    for (;;) {
        char *lang = read_str();
        if (!lang) break;
        char *prompt = read_str();
        uint32_t n = 0;
        if (!prompt || !read_u32(&n) || n > 16000u * 600u) { free(lang); free(prompt); break; }
        int16_t *pcm16 = malloc((size_t)n * 2 + 2);
        float *pcm = malloc((size_t)n * sizeof(float) + 4);
        if (!pcm16 || !pcm || (n && !read_all(pcm16, (size_t)n * 2))) break;
        for (uint32_t i = 0; i < n; i++) pcm[i] = pcm16[i] / 32768.0f;  /* as miniaudio's s16 -> f32 */

        double started = now_ms();
        struct whisper_state *state = whisper_init_state(ctx);
        double state_ms = now_ms() - started;
        struct whisper_full_params p = whisper_full_default_params(WHISPER_SAMPLING_BEAM_SEARCH);
        p.print_realtime = false;
        p.print_progress = false;
        p.print_timestamps = false;
        p.print_special = false;
        p.translate = false;
        p.language = lang;
        p.detect_language = false;
        p.n_threads = threads;
        p.offset_ms = 0;
        p.duration_ms = 0;
        p.token_timestamps = false;
        p.thold_pt = 0.01f;
        p.max_len = 0;
        p.split_on_word = false;
        p.audio_ctx = 0;
        p.initial_prompt = prompt[0] ? prompt : NULL;
        p.carry_initial_prompt = false;
        p.greedy.best_of = 5;
        p.beam_search.beam_size = 5;
        p.temperature = 0.0f;
        p.temperature_inc = 0.2f;
        p.entropy_thold = 2.4f;
        p.logprob_thold = -1.0f;
        p.no_speech_thold = 0.6f;
        p.no_timestamps = true;
        p.suppress_nst = false;
        p.vad = false;

        if (!state || whisper_full_with_state(ctx, state, p, pcm, (int)n) != 0) {
            reply(1, "whisper failed", 0);
        } else {
            size_t cap = 256, len = 0;
            char *text = malloc(cap);
            text[0] = 0;
            int segments = whisper_full_n_segments_from_state(state);
            for (int i = 0; i < segments; i++) {
                const char *s = whisper_full_get_segment_text_from_state(state, i);
                size_t sl = strlen(s);
                if (len + sl + 2 > cap) { cap = (len + sl + 2) * 2; text = realloc(text, cap); }
                memcpy(text + len, s, sl);
                len += sl;
                text[len++] = '\n';
                text[len] = 0;
            }
            if (getenv("NARU_WHISPERD_TRACE")) fprintf(stderr, "naru-whisperd: state %.0fms total %.0fms\n", state_ms, now_ms() - started);
            reply(0, text, (uint32_t)(now_ms() - started));
            free(text);
        }
        if (state) whisper_free_state(state);
        free(pcm16); free(pcm); free(lang); free(prompt);
    }
    whisper_free(ctx);
    return 0;
}
