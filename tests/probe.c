/* The test driver compares the trace with this process's printed addresses. */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <intrin.h>

enum { N = 5003 };
static volatile uint32_t a[N], b[N];
static uint8_t src[517], dst[517];

__declspec(noinline) static DWORD WINAPI copy_once(void *arg)
{
    const int shift = (int)(uintptr_t)arg;
    for (int i = shift; i < N; ++i)
        b[i] = a[i] + 5;
    return 0;
}

int main(int argc, char **argv)
{
    printf("a=%p b=%p src=%p dst=%p n=%d\n", (void *)a, (void *)b, src, dst, N);
    fflush(stdout);
    for (int i = 0; i < N; ++i)
        a[i] = i;
    copy_once(NULL);
    __movsb(dst, src, sizeof(src));
    if (argc >= 2 && argv[1][0] == 't') {
        HANDLE h = CreateThread(NULL, 0, copy_once, (void *)3, 0, NULL);
        if (!h || WaitForSingleObject(h, 10000) != WAIT_OBJECT_0)
            return 3;
        CloseHandle(h);
    }
    if (argc >= 2 && argv[1][0] == 's') {
        int repeats = argc >= 3 ? atoi(argv[2]) : 15;
        for (int j = 0; j < repeats; ++j) {
            Sleep(120);
            copy_once(NULL);
        }
    }
    if (argc >= 2 && argv[1][0] == 'b') {
        int repeats = argc >= 3 ? atoi(argv[2]) : 100;
        for (int j = 0; j < repeats; ++j)
            copy_once(NULL);
    }
    return 0;
}
