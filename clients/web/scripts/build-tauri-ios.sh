#!/usr/bin/env bash
set -euo pipefail

# Build an unsigned arm64 iOS IPA (for AltStore / SideStore / TrollStore / Sideloadly self-signing)
# for the Pure-Rust + Tauri v2 unified client. Must run on macOS with Xcode installed.
# Usage:
#   bash clients/web/scripts/build-tauri-ios.sh [--out-dir /path/to/out]

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "iOS IPA packaging requires macOS with Xcode." >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
WEB_DIR="$REPO_ROOT/clients/web"
TAURI_DIR="$WEB_DIR/src-tauri"
APPLE_DIR="$TAURI_DIR/gen/apple"
APP_ID="io.pulppark.app"
OUT_DIR="$REPO_ROOT/test/release-artifacts"
XCODEGEN_VERSION="${XCODEGEN_VERSION:-2.49.1}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

VERSION="$(sed -n 's/^version = "\([^"]*\)"$/\1/p' "$TAURI_DIR/Cargo.toml" | head -n 1)"
if [[ -z "$VERSION" ]]; then
  echo "Failed to read version from clients/web/src-tauri/Cargo.toml" >&2
  exit 1
fi

BUILD_NUMBER="$(sed -n 's/^version:[[:space:]]*[0-9][^+-]*+\([0-9][0-9]*\).*$/\1/p' "$REPO_ROOT/pubspec.yaml" | head -n 1)"
if [[ -z "$BUILD_NUMBER" ]]; then
  BUILD_NUMBER="1"
fi

IOS_SDK="$(xcrun --sdk iphoneos --show-sdk-path)"
export IPHONEOS_DEPLOYMENT_TARGET="15.0"
export BINDGEN_EXTRA_CLANG_ARGS_aarch64_apple_ios="--sysroot=${IOS_SDK} -miphoneos-version-min=15.0"
export CARGO_TERM_COLOR=always

STAGE="$(mktemp -d)"
trap 'rm -rf -- "$STAGE"' EXIT

SHIM_BIN="$STAGE/shims"
mkdir -p "$SHIM_BIN"
export PATH="$SHIM_BIN:$PATH"

echo "[1/5] Preparing Tauri CLI & iOS build helpers..."
if ! command -v tauri >/dev/null 2>&1; then
  CLI_DIR="$STAGE/tauri-cli"
  mkdir -p "$CLI_DIR"
  npm install --no-audit --no-fund --prefix "$CLI_DIR" @tauri-apps/cli@^2
  export PATH="$CLI_DIR/node_modules/.bin:$PATH"
fi
tauri --version

# Use prebuilt universal XcodeGen binary to avoid slow Homebrew source builds on Intel macOS runners.
if ! command -v xcodegen >/dev/null 2>&1; then
  echo "Downloading prebuilt XcodeGen ${XCODEGEN_VERSION}..."
  curl -fsSL "https://github.com/yonaskolb/XcodeGen/releases/download/${XCODEGEN_VERSION}/xcodegen.zip" -o "$STAGE/xcodegen.zip"
  mkdir -p "$STAGE/xcodegen"
  unzip -q "$STAGE/xcodegen.zip" -d "$STAGE/xcodegen"
  XCODEGEN_BIN="$(find "$STAGE/xcodegen" -type f -name xcodegen | head -n 1)"
  if [[ -z "$XCODEGEN_BIN" ]]; then
    echo "Failed to locate xcodegen binary inside xcodegen.zip" >&2
    exit 1
  fi
  chmod +x "$XCODEGEN_BIN"
  export PATH="$(dirname "$XCODEGEN_BIN"):$PATH"
fi
xcodegen --version

# cargo-mobile2 checks for `idevicesyslog` (libimobiledevice) even for offline CI packaging.
# Provide a no-op shim when absent so CI does not spend ~15 minutes compiling libimobiledevice/openssl from source.
if ! command -v idevicesyslog >/dev/null 2>&1; then
  cat > "$SHIM_BIN/idevicesyslog" <<'EOF'
#!/bin/sh
exit 0
EOF
  chmod +x "$SHIM_BIN/idevicesyslog"
fi

echo "[2/5] Initializing Tauri v2 iOS Xcode project (version=$VERSION, build=$BUILD_NUMBER)..."
if [[ ! -d "$APPLE_DIR" ]]; then
  (
    cd "$WEB_DIR"
    tauri ios init --ci --skip-targets-install
  )
fi

PLIST_PATH="$(find "$APPLE_DIR" -maxdepth 3 -name 'Info.plist' ! -path '*/DerivedData/*' ! -path '*.app/*' ! -path '*.xcarchive/*' | head -n 1)"
if [[ -n "$PLIST_PATH" && -f "$PLIST_PATH" ]]; then
  echo "[3/5] Verifying Info.ios.plist merge source & base Info.plist ($PLIST_PATH)..."
  /usr/libexec/PlistBuddy -c "Delete :NSAppTransportSecurity" "$PLIST_PATH" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity dict" "$PLIST_PATH"
  /usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true" "$PLIST_PATH"
  /usr/libexec/PlistBuddy -c "Delete :ITSAppUsesNonExemptEncryption" "$PLIST_PATH" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy -c "Add :ITSAppUsesNonExemptEncryption bool false" "$PLIST_PATH"
fi

echo "[4/5] Building unsigned arm64 iOS archive via Tauri CLI (no-sign, archive-only)..."
(
  cd "$WEB_DIR"
  tauri ios build --ci --target aarch64 --no-sign --archive-only --build-number "$BUILD_NUMBER"
)

APP_PATH="$(find "$APPLE_DIR/build" -maxdepth 5 -path '*.xcarchive/Products/Applications/*.app' | head -n 1)"
if [[ -z "$APP_PATH" || ! -d "$APP_PATH" ]]; then
  echo "Failed to locate compiled .app bundle inside $APPLE_DIR/build/*.xcarchive" >&2
  find "$APPLE_DIR/build" -maxdepth 5 || true
  exit 1
fi

APP_PLIST="$APP_PATH/Info.plist"
EXEC_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP_PLIST")"
BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP_PLIST")"
SHORT_VER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP_PLIST")"
LOCAL_NET="$(/usr/libexec/PlistBuddy -c 'Print :NSAppTransportSecurity:NSAllowsLocalNetworking' "$APP_PLIST" 2>/dev/null || echo "false")"

echo "Built app bundle: $APP_PATH (exec=$EXEC_NAME, id=$BUNDLE_ID, version=$SHORT_VER, localNet=$LOCAL_NET)"
lipo "$APP_PATH/$EXEC_NAME" -verify_arch arm64
test "$BUNDLE_ID" = "$APP_ID"
test "$SHORT_VER" = "$VERSION"
test "$LOCAL_NET" = "true"

echo "[5/5] Packaging unsigned sideloadable .ipa..."
mkdir -p "$OUT_DIR" "$STAGE/ipa/Payload"
ditto "$APP_PATH" "$STAGE/ipa/Payload/$(basename "$APP_PATH")"

IPA_NAME="PulpPark-${VERSION}-ios-arm64-unsigned.ipa"
IPA_PATH="$OUT_DIR/$IPA_NAME"
rm -f "$IPA_PATH" "$IPA_PATH.sha256"
ditto -c -k --keepParent "$STAGE/ipa/Payload" "$IPA_PATH"

(
  cd "$OUT_DIR"
  shasum -a 256 "$IPA_NAME" > "${IPA_NAME}.sha256"
  ls -lh "$IPA_NAME" "${IPA_NAME}.sha256"
  cat "${IPA_NAME}.sha256"
)
