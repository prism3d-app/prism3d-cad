// The C++ runtime references these even without a filesystem. Resolve them
// locally: no environment variables, no open descriptors and no host imports.
#include <wasi/api.h>
extern "C" __wasi_errno_t __wasi_environ_sizes_get(__wasi_size_t* count, __wasi_size_t* size) {
    *count = *size = 0;
    return 0;
}
extern "C" __wasi_errno_t __wasi_environ_get(uint8_t**, uint8_t*) { return 0; }
extern "C" __wasi_errno_t __wasi_fd_close(__wasi_fd_t) { return __WASI_ERRNO_BADF; }
