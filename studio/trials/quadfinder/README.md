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
