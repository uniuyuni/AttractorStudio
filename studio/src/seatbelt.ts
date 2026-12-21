/**
 * A macOS sandbox profile (Seatbelt) for a CLI whose own confinement is not enough: the whole CLI and everything it
 * starts run inside it. Closed unless listed:
 *   read   system folders, the tools' install folders, the work folder, the CLI's private home
 *   write  the work folder (not its .git) and the CLI's private home
 *   network  one port on this Mac (the metering gateway)
 *   no Apple Events, no Launch Services, no keychain (their Mach services are not listed)
 * Modelled on the profile Gemini CLI ships (sandbox-macos-strict-open.sb), with the network and home closed.
 */
export interface SeatbeltSpec { workdir: string; privateDir: string; readable: string[]; writable: string[]; port: number }

const s = (p: string) => `"${p.replace(/[\\"]/g, '\\$&')}"`;
/** /var and /tmp are links into /private; the sandbox sees the real path. */
const real = (p: string) => (/^\/(var|tmp|etc)(\/|$)/.test(p) ? `/private${p}` : p).replace(/\/+$/, '');
const subpaths = (list: string[]) => [...new Set(list.map(real))].map((p) => `  (subpath ${s(p)})`).join('\n');

const SYSTEM_READ = ['/usr', '/bin', '/sbin', '/System', '/Library', '/opt', '/dev', '/Applications', '/private/etc', '/private/var/db', '/private/var/select'];

/** Not `kern.procargs2`: it shows other programs' environments. */
const SYSCTL = [
  'hw.activecpu', 'hw.busfrequency_compat', 'hw.byteorder', 'hw.cacheconfig', 'hw.cachelinesize', 'hw.cachelinesize_compat', 'hw.cpufamily', 'hw.cpufrequency_compat', 'hw.cputype', 'hw.cpusubtype',
  'hw.l1dcachesize_compat', 'hw.l1icachesize_compat', 'hw.l2cachesize_compat', 'hw.l3cachesize_compat', 'hw.logicalcpu', 'hw.logicalcpu_max', 'hw.machine', 'hw.memsize', 'hw.model', 'hw.ncpu', 'hw.nperflevels',
  'hw.packages', 'hw.pagesize', 'hw.pagesize_compat', 'hw.physicalcpu', 'hw.physicalcpu_max', 'hw.tbfrequency_compat', 'hw.vectorunit',
  'kern.argmax', 'kern.hostname', 'kern.maxfilesperproc', 'kern.maxproc', 'kern.osproductversion', 'kern.osrelease', 'kern.ostype', 'kern.osvariant_status', 'kern.osversion',
  'kern.secure_kernel', 'kern.usrstack64', 'kern.version', 'sysctl.proc_cputype', 'vm.loadavg',
];

export function seatbeltProfile(o: SeatbeltSpec): string {
  return `(version 1)
(deny default)

(allow process-exec process-fork)
(allow process-info* (target same-sandbox))
(allow signal (target same-sandbox))

; names and sizes only, not contents and not folder listings: programs walk the parent folders of what they open
(allow file-read-metadata)
(allow file-read* (literal "/")
${subpaths([...SYSTEM_READ, o.workdir, o.privateDir, ...o.readable, ...o.writable])})
(deny file-read-data (subpath "/Library/Keychains"))

(allow file-write*
${subpaths([o.workdir, o.privateDir, ...o.writable])}
  (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/dtracehelper"))
(deny file-write* (subpath ${s(real(o.workdir) + '/.git')}))

(allow pseudo-tty)
(allow file-read* file-write* file-ioctl (literal "/dev/ptmx") (regex #"^/dev/tty"))

(allow sysctl-read
${SYSCTL.map((n) => `  (sysctl-name "${n}")`).join('\n')}
  (sysctl-name-prefix "hw.optional.") (sysctl-name-prefix "hw.perflevel"))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))
(allow ipc-posix-sem)

(allow network-outbound (remote ip "localhost:${o.port}"))
`;
}
