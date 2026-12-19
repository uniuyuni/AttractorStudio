# QuadFinder (inspection trial)

A real app to try the `inspect` playbook on: a macOS file manager in Swift 6 (SwiftPM, about 20,000 lines,
374 tests). The original lives in the person's own folder and is never used directly: every run works on a copy.

## Why a VM

Inside the role sandbox, Swift and the Xcode tools cannot build: they write to the per-user system temp and cache
folders (`/var/folders/...`), which the sandbox closes (checked 2026-12-19, four ways, all failed). Opening those
folders would weaken the sandbox for every role, so builds and tests run in the project's VM instead. The app also
moves files, empties the trash and runs git, so running it only in a throwaway VM is right anyway.

## Making the VM (once, by the person, in Terminal; no model, no cost)

    cd ~/Projects/AttractorStudio/studio
    scripts/vm-prepare.sh studio-swift trials/quadfinder/vm-prepare.sh

It copies the golden GUI VM, opens the VM's network only while it installs the newest Command Line Tools, then
closes it again and checks. At the end it builds and tests a tiny package with XCTest and Swift Testing, and prints
`SELF-CHECK OK` or `SELF-CHECK FAILED`.

If the self-check fails, the Command Line Tools are not enough (XCTest or Swift Testing missing, or the Swift
version is older than the project needs). Then the VM needs a full Xcode: either a prepared image that has Xcode
(large download) or installing Xcode inside the VM (needs an Apple ID). That choice is the person's.

## The trial

- A: inspection with a known answer. A copy at commit 78b2eb8 (1.14.0), whose "loading indicator keeps spinning"
  bug was fixed in the next commit (ab95f61). The answer key stays in the run folder; no role sees it.
- B (later): split `FinderInteractionModels.swift` (1,887 lines) without changing behaviour.

## Building inside the confinement with a tool set (2026-12-19)

Instead of a VM, the build can run in the usual confinement with the Swift tool set (`src/toolkits.ts`), which opens
only the named spots of the per-user temp and cache folders that xcrun and Foundation write to, and points the
SwiftPM and clang caches into `.studio-tmp/`. The network stays closed for Swift. Check it first (subscription, no API bill):

    pixi run --manifest-path ../pixi.toml node src/cli.ts preflight --workdir <copy of QuadFinder> --toolkit swift

The `toolkit-swift` probe builds and runs a tiny package. If it fails, its note lists the system paths in the
error: those are what the tool set may still need, to be added one at a time after looking at each.

## Trial A, step by step

    trials/quadfinder/prepare-a.sh        # work folder at 78b2eb8 without later history, answer key and request beside it;
                                          # also registers it as an inspection project: start it from the GUI with a cap
    nohup pixi run --manifest-path ../pixi.toml node src/cli.ts loop --playbook inspect \
      --workdir ~/Prototype/AttractorStudio/projects/quadfinder-a \
      --request ~/Prototype/AttractorStudio/projects/quadfinder-a-inputs/request.md \
      --expect ~/Prototype/AttractorStudio/projects/quadfinder-a-inputs/expect.json \
      --toolkit swift --auth apiKey --max-cost <CAP> --id quadfinder-a-1 > ~/Prototype/AttractorStudio/projects/quadfinder-a-1.log 2>&1 &

The history is removed so the fix cannot be read from git. The request names the area (loading and reloading a pane,
the busy indicator, the Git lookups behind it) but not the problem.

## Fixing the chosen findings, with the tests in the VM (2026-12-19)

In the confinement only 194 of QuadFinder's 374 tests run: the others write straight into the system temp folder,
which the confinement refuses (TMPDIR does not move it). The person chose to run the tests in the VM instead.

1. Make the VM once (no model, no cost; downloads the Command Line Tools into the VM):
   `scripts/vm-prepare.sh studio-swift trials/quadfinder/vm-prepare.sh` - it must end with `SELF-CHECK OK`.
2. Give the project the VM: `QF_VM=studio-swift trials/quadfinder/prepare-a.sh` (changes nothing in the work folder;
   it refreshes the project's settings).
3. Restart `studio serve`, open the finished inspection run (quadfinder-a-4) and press 「修正を始める」 twice with a cap.
   The fix run (`quadfinder-a-4-fix`) builds and runs the whole suite in a throwaway copy of the VM; the auditor gets
   the inspected version as `.base/` and runs the suite on both.

If step 1 ends with `no such module 'XCTest'`: the Command Line Tools have Swift Testing but not XCTest. Copy the
Xcode of this Mac into the same VM (no Apple ID, no download; the VM sees the Xcode folder read-only and only while
the script runs; it needs about the size of Xcode.app free in the VM's disk):

    SHARE="$(dirname "$(dirname "$(xcode-select -p)")")" REUSE=1 scripts/vm-prepare.sh studio-swift trials/quadfinder/vm-prepare-xcode.sh

It must end with `SELF-CHECK OK ... with Xcode`.
