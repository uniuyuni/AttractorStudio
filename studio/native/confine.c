/*
 * Loaded into an app under test (DYLD_INSERT_LIBRARIES) before any code of its own runs: puts the process, and all it
 * starts, in the sandbox described in the file STUDIO_CONFINE names. Whatever goes wrong, the app ends here.
 * Wrapping the app in sandbox-exec does not work: macOS then no longer sees an app, and no window appears.
 */
#include <fcntl.h>
#include <sandbox.h>
#include <stdint.h>
#include <stdlib.h>
#include <unistd.h>

#pragma clang diagnostic ignored "-Wdeprecated-declarations"

__attribute__((constructor)) static void confine(void) {
  static char profile[65536];
  const char *file = getenv("STUDIO_CONFINE");
  int fd = file ? open(file, O_RDONLY) : -1;
  ssize_t n = fd < 0 ? -1 : read(fd, profile, sizeof profile - 1);
  if (n <= 0 || n == (ssize_t)sizeof profile - 1) _exit(97);
  close(fd);
  char *why = NULL;
  if (sandbox_init(profile, 0, &why) != 0) _exit(98);
  /* Programs the app starts are in the same sandbox already, and entering it twice fails. */
  unsetenv("DYLD_INSERT_LIBRARIES");
  unsetenv("STUDIO_CONFINE");
}
