/*
 * confined PID FILE: asks macOS, from outside, what the running process may do. Prints "confined" only when it can
 * neither read nor write FILE, reach the network, open other apps nor send them Apple Events, and when it stands for
 * itself in macOS's privacy permissions: started on behalf of Agent Screen it would share that app's permission to see
 * and operate the whole screen. The process itself has no say in the answer.
 */
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/types.h>

extern int sandbox_check(pid_t pid, const char *operation, int type, ...);
enum { NO_FILTER = 0, PATH = 1, QUIET = 0x40000000 };

int main(int argc, char **argv) {
  if (argc != 3) return 2;
  pid_t pid = (pid_t)atoi(argv[1]);
  if (pid <= 1) return 2;
  int bad = 0;
  const char *files[] = {"file-read-data", "file-write-data"};
  for (int i = 0; i < 2; i++)
    if (sandbox_check(pid, files[i], PATH | QUIET, argv[2]) != 1) { printf("allowed: %s\n", files[i]); bad = 1; }
  const char *ops[] = {"network-outbound", "lsopen", "appleevent-send"};
  for (int i = 0; i < 3; i++)
    if (sandbox_check(pid, ops[i], NO_FILTER | QUIET) != 1) { printf("allowed: %s\n", ops[i]); bad = 1; }
  pid_t (*responsible)(pid_t) = (pid_t (*)(pid_t))dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
  pid_t owner = responsible ? responsible(pid) : -1;
  if (owner != pid) { printf("shares the permissions of process %d\n", (int)owner); bad = 1; }
  if (!bad) puts("confined");
  return bad;
}
