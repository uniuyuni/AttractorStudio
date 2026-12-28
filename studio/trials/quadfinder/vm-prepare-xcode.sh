#!/bin/bash
# Xcode for QuadFinder inside the project's VM, copied from the person's own Mac (no Apple ID, no download).
# Run by scripts/vm-prepare.sh with the host's Xcode shared read-only, only while this script runs:
#   SHARE="$(dirname "$(dirname "$(xcode-select -p)")")" REUSE=1 scripts/vm-prepare.sh studio-swift trials/quadfinder/vm-prepare-xcode.sh
# (REUSE=1 keeps the studio-swift VM made before; REPLACE=1 starts again from the golden VM.)
# Why: the Command Line Tools have Swift Testing but not XCTest, and QuadFinder's tests use both.
# Result: /Applications/Xcode.app in the VM, selected with xcode-select, licence accepted, and a self-check that
# `swift test` runs a tiny package with both XCTest and Swift Testing.
# Holds: Xcode with Swift, XCTest and Swift Testing (`swift build`, `swift test`, `xcodebuild`)
set -euo pipefail

if [ -d /Applications/Xcode.app/Contents/Developer ]; then
  echo "== Xcode is already in this VM; only checking it"
else
SRC="/Volumes/My Shared Files/host"
[ -d "$SRC/Contents/Developer" ] || { echo "the host's Xcode is not shared at $SRC (run with SHARE=<path to Xcode.app>)"; exit 1; }
echo "== Xcode to copy: $(defaults read "$SRC/Contents/Info" CFBundleShortVersionString 2>/dev/null || echo '?')"

echo "== macOS in the VM against what this Xcode needs"
HAVE=$(sw_vers -productVersion)
NEED=$(defaults read "$SRC/Contents/Info" LSMinimumSystemVersion 2>/dev/null || echo 0)
echo "VM macOS $HAVE, Xcode needs $NEED or later"
if [ "$(printf '%s\n%s\n' "$NEED" "$HAVE" | sort -V | head -1)" != "$NEED" ]; then
  echo "THE VM'S macOS IS TOO OLD for this Xcode; nothing was copied"; exit 1
fi

echo "== free space in the VM"
df -h / | tail -1
FREE_GB=$(df -g / | awk 'NR==2 {print $4}')
NEED_GB=$(( $(du -sg "$SRC" | awk '{print $1}') + 5 ))
echo "free ${FREE_GB} GB, needed about ${NEED_GB} GB"
[ "$FREE_GB" -ge "$NEED_GB" ] || { echo "NOT ENOUGH SPACE in the VM's disk; nothing was copied"; exit 1; }

echo "== copying Xcode into /Applications (this takes a while)"
echo admin | sudo -S -p '' ditto "$SRC" /Applications/Xcode.app
echo admin | sudo -S -p '' xcode-select -s /Applications/Xcode.app/Contents/Developer
echo admin | sudo -S -p '' xcodebuild -license accept
echo admin | sudo -S -p '' xcodebuild -runFirstLaunch || echo "(runFirstLaunch reported a problem; the self-check below decides)"
fi
xcode-select -p
swift --version

echo "== self-check: build and test a tiny package with XCTest and Swift Testing"
D=$HOME/swift-selfcheck-xcode
mkdir -p "$D/Sources/Tiny" "$D/Tests/TinyTests"
cd "$D"
cat > Package.swift <<'EOF'
// swift-tools-version: 6.0
import PackageDescription
let package = Package(
  name: "Tiny",
  platforms: [.macOS(.v14)],
  targets: [.target(name: "Tiny"), .testTarget(name: "TinyTests", dependencies: ["Tiny"])]
)
EOF
cat > Sources/Tiny/Tiny.swift <<'EOF'
public func twice(_ x: Int) -> Int { x * 2 }
EOF
cat > Tests/TinyTests/TinyXCTests.swift <<'EOF'
import XCTest
@testable import Tiny
final class TinyXCTests: XCTestCase { func testTwice() { XCTAssertEqual(twice(2), 4) } }
EOF
cat > Tests/TinyTests/TinySwiftTests.swift <<'EOF'
import Testing
@testable import Tiny
@Test func twiceWorks() { #expect(twice(3) == 6) }
EOF
swift build
swift test 2>&1 | tee test.log
grep -q "Executed 1 test" test.log || { echo "SELF-CHECK FAILED: XCTest did not run"; exit 1; }
grep -Eq "Test run with 1 test.*passed" test.log || { echo "SELF-CHECK FAILED: Swift Testing did not run"; exit 1; }
echo "SELF-CHECK OK: swift build, XCTest and Swift Testing all work with Xcode"
