#!/bin/bash
# Swift toolchain for QuadFinder inside the project's VM (run by scripts/vm-prepare.sh, network open only meanwhile).
#   scripts/vm-prepare.sh studio-swift trials/quadfinder/vm-prepare.sh
# Result: the newest Command Line Tools that softwareupdate offers for this macOS, selected with xcode-select,
# and a self-check that `swift build` and `swift test` work for a tiny package with both XCTest and Swift Testing
# (the two test libraries QuadFinder uses). No Apple ID is needed. If the self-check fails, the Command Line Tools
# are not enough and the VM needs a full Xcode (see trials/quadfinder/README.md).
set -euo pipefail

echo "== tools already in the VM"
xcode-select -p 2>/dev/null || echo "(no developer tools selected)"
swift --version 2>/dev/null || echo "(no swift)"

echo "== newest Command Line Tools offered for this macOS"
touch /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
label=$(softwareupdate -l 2>/dev/null | sed -n 's/^.*\* Label: \(Command Line Tools.*\)$/\1/p' | sort -V | tail -1)
if [ -n "$label" ]; then
  echo "installing: $label"
  echo admin | sudo -S -p '' softwareupdate -i "$label" --verbose
else
  echo "softwareupdate offers no Command Line Tools update; keeping what is installed"
fi
rm -f /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
echo admin | sudo -S -p '' xcode-select -s /Library/Developer/CommandLineTools
sw_vers
swift --version

echo "== self-check: build and test a tiny package with XCTest and Swift Testing"
D=$HOME/swift-selfcheck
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
echo "SELF-CHECK OK: swift build, XCTest and Swift Testing all work with the Command Line Tools"
