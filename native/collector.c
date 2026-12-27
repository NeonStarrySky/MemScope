/* MemScope for Windows x86/x64. A record describes an attempted user-mode
 * data access. Neither application memory contents nor command lines are copied. */
#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include "dr_api.h"
#include "drmgr.h"
#include "drreg.h"
#include "drutil.h"
#include "drx.h"

enum { BATCH = 4096, MAX_EVENTS = 10000000 };
enum { RECORDING, FINISHED, LIMITED, STOPPED, IO_ERROR };

typedef struct {
    char magic[8];
    uint32_t bytes, stride, bits, include_libraries, pid, status;
    uint64_t image_base, image_end;
    uint32_t limit, skip, missed_sites, manual;
    char name[64];
} Header;

typedef struct {
    uint64_t address, pc;
    uint32_t flags, tid;
} Event;

_Static_assert(sizeof(Header) == 128 && offsetof(Header, name) == 64, "header layout");
_Static_assert(sizeof(Event) == 24 && offsetof(Event, flags) == 16, "event layout");

static Header header = { { 'M','S','C','O','P','E','0','1' }, 128, 24, sizeof(void *) * 8 };
static drx_buf_t *buffer;
static void *gate;
static file_t output = INVALID_FILE;
static volatile int done, missed;
static uint32_t count, ignore;
static char stop_file[1024], start_file[1024];
static bool waiting_for_start;
static uint64_t check_after;

static bool write_all(const void *data, size_t bytes)
{
    const byte *p = (const byte *)data;
    while (bytes != 0) {
        ssize_t n = dr_write_file(output, p, bytes);
        if (n <= 0)
            return false;
        p += n;
        bytes -= n;
    }
    return true;
}

/* The file length is the source of truth even if the program exits abruptly. */
static void finish(uint32_t status)
{
    dr_atomic_store32(&done, 1);
    if (output == INVALID_FILE)
        return;
    header.status = status;
    header.missed_sites = dr_atomic_load32(&missed);
    if (!dr_file_seek(output, 0, DR_SEEK_SET) || !write_all(&header, sizeof(header)))
        dr_fprintf(STDERR, "MemScope: failed to finalize the trace header.\n");
    dr_close_file(output);
    output = INVALID_FILE;
}

static void flush(void *ctx, void *data, size_t bytes)
{
    if (bytes == 0 || dr_atomic_load32(&done))
        return;
    Event *batch = (Event *)data;
    uint32_t n = (uint32_t)(bytes / sizeof(Event));
    const uint32_t tid = (uint32_t)dr_get_thread_id(ctx);
    /* The hot path only stores address, PC and flags. Thread identity is
     * constant throughout a batch and does not require a per-access TLS read. */
    for (uint32_t i = 0; i < n; ++i) {
#ifndef X64
        batch[i].address &= UINT32_MAX;
        batch[i].pc &= UINT32_MAX;
#endif
        batch[i].tid = tid;
    }
    dr_mutex_lock(gate);
    if (!dr_atomic_load32(&done)) {
        if (waiting_for_start) {
            if (dr_file_exists(stop_file)) {
                finish(STOPPED);
                dr_mutex_unlock(gate);
                return;
            }
            if (!dr_file_exists(start_file)) {
                dr_mutex_unlock(gate);
                return;
            }
            /* The first committed batch may straddle the user's click.
             * Keep it so a short interaction is visible even on program exit. */
            waiting_for_start = false;
        }
        uint32_t skip = n < ignore ? n : ignore;
        ignore -= skip;
        n -= skip;
        if (n > header.limit - count)
            n = header.limit - count;
        if (n && !write_all(batch + skip, n * sizeof(Event))) {
            finish(IO_ERROR);
        } else {
            count += n;
            if (count == header.limit) {
                finish(LIMITED);
            } else {
                uint64_t now = dr_get_milliseconds();
                if (now >= check_after) {
                    check_after = now + 80;
                    if (dr_file_exists(stop_file))
                        finish(STOPPED);
                }
            }
        }
        /* Re-translate the main image without instrumentation after the cap.
         * This is asynchronous. Never terminate or suspend the target. */
        if (dr_atomic_load32(&done)) {
            dr_delay_flush_region((app_pc)(ptr_uint_t)header.image_base,
                (size_t)(header.image_end - header.image_base), 0, NULL);
        }
    }
    dr_mutex_unlock(gate);
}

static bool wanted(app_pc pc)
{
    uint64_t a = (ptr_uint_t)pc;
    return pc != NULL && !dr_atomic_load32(&done) &&
           (header.include_libraries || (a >= header.image_base && a < header.image_end));
}

static dr_emit_flags_t expand(void *ctx, void *tag, instrlist_t *bb,
                              bool trace, bool translating)
{
    if (wanted(dr_fragment_app_pc(tag))) {
        if (!drutil_expand_rep_string(ctx, bb) || !drx_expand_scatter_gather(ctx, bb, NULL))
            dr_atomic_add32_return_sum(&missed, 1);
        /* The capture state may change before DR translates a buffer fault.
         * Preserve the actual mappings for code emitted while recording. */
        return DR_EMIT_STORE_TRANSLATIONS;
    }
    return DR_EMIT_DEFAULT;
}

static void record_operand(void *ctx, instrlist_t *bb, instr_t *at, instr_t *original,
                           opnd_t ref, app_pc pc, bool write)
{
    uint32_t size = drutil_opnd_mem_size_in_bytes(ref, original);
    if (!size || size > 0x00ffffff) {
        dr_atomic_add32_return_sum(&missed, 1);
        return;
    }
    uint32_t flags = size | (write ? 0x80000000u : 0u);
    if (opnd_is_base_disp(ref) && opnd_get_base(ref) == DR_REG_XSP)
        flags |= 0x40000000u;

    reg_id_t cursor = DR_REG_NULL, addr = DR_REG_NULL;
    bool ok = false;
    if (drreg_reserve_register(ctx, bb, at, NULL, &cursor) != DRREG_SUCCESS)
        goto end;
    if (drreg_reserve_register(ctx, bb, at, NULL, &addr) != DRREG_SUCCESS)
        goto release_cursor;
    /* A read-modify-write instruction may reuse a scratch register that still
     * holds its last effective address instead of the application's value. */
    if ((opnd_uses_reg(ref, cursor) &&
         drreg_get_app_value(ctx, bb, at, cursor, cursor) != DRREG_SUCCESS) ||
        (opnd_uses_reg(ref, addr) &&
         drreg_get_app_value(ctx, bb, at, addr, addr) != DRREG_SUCCESS) ||
        !drutil_insert_get_mem_addr(ctx, bb, at, ref, addr, cursor))
        goto release_both;

    drx_buf_insert_load_buf_ptr(ctx, buffer, bb, at, cursor);
    if (!drx_buf_insert_buf_store(ctx, buffer, bb, at, cursor, DR_REG_NULL,
                                  opnd_create_reg(addr), OPSZ_PTR, offsetof(Event, address)))
        goto release_both;
    instrlist_insert_mov_immed_ptrsz(ctx, (ptr_int_t)pc, opnd_create_reg(addr),
                                     bb, at, NULL, NULL);
    if (!drx_buf_insert_buf_store(ctx, buffer, bb, at, cursor, DR_REG_NULL,
                                  opnd_create_reg(addr), OPSZ_PTR, offsetof(Event, pc)) ||
        /* x64 immediate-to-memory encoding expects a sign-extended imm32.
         * WRITE sets bit 31, so a plain uint32_t here is not encodable. */
        !drx_buf_insert_buf_store(ctx, buffer, bb, at, cursor, DR_REG_NULL,
                                  OPND_CREATE_INT32((int32_t)flags), OPSZ_4, offsetof(Event, flags)))
        goto release_both;
    drx_buf_insert_update_buf_ptr(ctx, buffer, bb, at, cursor, DR_REG_NULL, sizeof(Event));
    ok = true;
release_both:
    drreg_unreserve_register(ctx, bb, at, addr);
release_cursor:
    drreg_unreserve_register(ctx, bb, at, cursor);
end:
    if (!ok)
        dr_atomic_add32_return_sum(&missed, 1);
}

static dr_emit_flags_t instrument(void *ctx, void *tag, instrlist_t *bb, instr_t *at,
                                  bool trace, bool translating, void *user_data)
{
    instr_t *op = drmgr_orig_app_instr_for_operands(ctx);
    if (!op || instr_is_prefetch(op))
        return DR_EMIT_DEFAULT;
    app_pc pc = instr_get_app_pc(op);
    if (!pc)
        pc = dr_fragment_app_pc(tag);
    if (!wanted(pc))
        return DR_EMIT_DEFAULT;
    for (int write = 0; write <= 1; ++write) {
        if (!(write ? instr_writes_memory(op) : instr_reads_memory(op)))
            continue;
        int n = write ? instr_num_dsts(op) : instr_num_srcs(op);
        for (int i = 0; i < n; ++i) {
            opnd_t ref = write ? instr_get_dst(op, i) : instr_get_src(op, i);
            if (opnd_is_memory_reference(ref))
                record_operand(ctx, bb, at, op, ref, pc, write != 0);
        }
    }
    return DR_EMIT_STORE_TRANSLATIONS;
}

static void shutdown_client(void)
{
    if (!dr_atomic_load32(&done))
        finish(FINISHED);
    drmgr_unregister_bb_app2app_event(expand);
    drmgr_unregister_bb_insertion_event(instrument);
    drx_buf_free(buffer);
    dr_mutex_destroy(gate);
    drutil_exit();
    drreg_exit();
    drx_exit();
    drmgr_exit();
}

static uint32_t number(const char *s)
{
    uint32_t value = 0;
    if (!*s)
        return UINT32_MAX;
    for (; *s; ++s) {
        if (*s < '0' || *s > '9' || value > 100000000)
            return UINT32_MAX;
        value = value * 10 + (*s - '0');
    }
    return value;
}

DR_EXPORT void dr_client_main(client_id_t id, int argc, const char *argv[])
{
    dr_set_client_name("MemScope memory-access profiler", "");
    if ((argc != 5 && argc != 6) || (header.limit = number(argv[2])) == 0 || header.limit > MAX_EVENTS ||
        (header.include_libraries = number(argv[3])) > 1 ||
        (header.skip = number(argv[4])) > 1000000000 ||
        (argc == 6 && (header.manual = number(argv[5])) > 1) ||
        dr_snprintf(start_file, sizeof(start_file), "%s.start", argv[1]) <= 0 ||
        dr_snprintf(stop_file, sizeof(stop_file), "%s.stop", argv[1]) <= 0) {
        dr_fprintf(STDERR, "MemScope: expected <new file> <limit> <all:0|1> <skip> [manual:0|1].\n");
        return;
    }
    module_data_t *image = dr_get_main_module();
    if (!image)
        return;
    header.image_base = (ptr_uint_t)image->start;
    header.image_end = (ptr_uint_t)image->end;
    dr_free_module_data(image);
    header.pid = dr_get_process_id();
    ignore = header.skip;
    waiting_for_start = header.manual != 0;
    dr_snprintf(header.name, sizeof(header.name), "%s", dr_get_application_name());
    header.name[sizeof(header.name)-1] = 0;
    output = dr_open_file(argv[1], DR_FILE_WRITE_REQUIRE_NEW);
    if (output == INVALID_FILE || !write_all(&header, sizeof(header))) {
        dr_fprintf(STDERR, "MemScope: cannot create trace file.\n");
        finish(IO_ERROR);
        return;
    }
    drreg_options_t regs = { sizeof(regs), 3, false };
    if (!drmgr_init() || !drutil_init() || drreg_init(&regs) != DRREG_SUCCESS ||
        !drx_init() || !(gate = dr_mutex_create()) ||
        !(buffer = drx_buf_create_trace_buffer(BATCH * sizeof(Event), flush)) ||
        !drmgr_register_exit_event(shutdown_client) ||
        !drmgr_register_bb_app2app_event(expand, NULL) ||
        !drmgr_register_bb_instrumentation_event(NULL, instrument, NULL)) {
        dr_fprintf(STDERR, "MemScope: collector initialization failed.\n");
        finish(IO_ERROR);
    }
}
