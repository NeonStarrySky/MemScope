/* Ordinary native program. No profiler headers, hooks or special build options. */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#define SIDE 128
#define CELLS (SIDE * SIDE)

int main(int argc, char **argv)
{
    const int tile = argc > 1 ? atoi(argv[1]) : SIDE;
    const int passes = argc > 2 ? atoi(argv[2]) : 4;
    if (tile < 0 || tile > SIDE || (tile && SIDE % tile) || passes < 1 || passes > 10000)
        return 2;
    volatile uint32_t *a = VirtualAlloc(NULL, CELLS * 2 * sizeof(*a),
                                       MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    if (!a)
        return 1;
    volatile uint32_t *b = a + CELLS;
    printf("base=%p\n", (void *)a);
    for (int i = 0; i < CELLS; ++i)
        a[i] = (uint32_t)i;
    for (int k = 0; k < passes; ++k) {
        if (tile == 0) {
            uint32_t random = 22699;
            for (int i = 0; i < CELLS; ++i) {
                random = random * 1664525u + 1013904223u;
                b[i] = a[(random >> 16) % CELLS];
            }
        } else {
            for (int y = 0; y < SIDE; y += tile)
                for (int x = 0; x < SIDE; x += tile)
                    for (int r = y; r < y + tile; ++r)
                        for (int c = x; c < x + tile; ++c)
                            b[c * SIDE + r] = a[r * SIDE + c];
        }
        volatile uint32_t *next = a;
        a = b;
        b = next;
    }
    printf("matrix[1][0] = %u\n", a[SIDE]);
    VirtualFree((void *)(a < b ? a : b), 0, MEM_RELEASE);
    return 0;
}
