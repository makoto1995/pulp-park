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

echo "[1/5] Ensuring @tauri-apps/cli@2 is available on PATH..."
if ! command -v tauri >/dev/null 2>&1; then
  CLI_DIR="$STAGE/tauri-cli"
  mkdir -p "$CLI_DIR"
  npm install --no-audit --no-fund --prefix "$CLI_DIR" @tauri-apps/cli@^2
  export PATH="$CLI_DIR/node_modules/.bin:$PATH"
fi
tauri --version

echo "[2/5] Initializing Tauri v2 iOS Xcode project (version=$VERSION, build=$BUILD_NUMBER)..."
if [[ ! -d "$APPLE_DIR" ]]; then
  (
    cd "$WEB_DIR"
    APPLE_DEVELOPMENT_TEAM="${APPLE_DEVELOPMENT_TEAM:-0000000000}" \
      tauri ios init --ci --skip-targets-install
  )
fi

XCODEPROJ="$(find "$APPLE_DIR" -maxdepth 2 -name '*.xcodeproj' | head -n 1)"
if [[ -z "$XCODEPROJ" || ! -d "$XCODEPROJ" ]]; then
  echo "Failed to locate generated .xcodeproj under $APPLE_DIR" >&2
  ls -la "$APPLE_DIR" || true
  exit 1
fi

PLIST_PATH="$(find "$APPLE_DIR" -maxdepth 3 -name 'Info.plist' ! -path '*/DerivedData/*' ! -path '*.app/*' | head -n 1)"
if [[ -z "$PLIST_PATH" || ! -f "$PLIST_PATH" ]]; then
  echo "Failed to locate iOS Info.plist under $APPLE_DIR" >&2
  exit 1
fi

echo "[3/5] Configuring Info.plist for local loopback networking & version metadata ($PLIST_PATH)..."
/usr/libexec/PlistBuddy -c "Delete :NSAppTransportSecurity" "$PLIST_PATH" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity dict" "$PLIST_PATH"
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true" "$PLIST_PATH"
/usr/libexec/PlistBuddy -c "Delete :ITSAppUsesNonExemptEncryption" "$PLIST_PATH" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :ITSAppUsesNonExemptEncryption bool false" "$PLIST_PATH"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$PLIST_PATH" || \
  /usr/libexec/PlistBuddy -c "Add :CFBundleShortVersionString string $VERSION" "$PLIST_PATH"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD_NUMBER" "$PLIST_PATH" || \
  /usr/libexec/PlistBuddy -c "Add :CFBundleVersion string $BUILD_NUMBER" "$PLIST_PATH"

SCHEME="$(xcodebuild -list -project "$XCODEPROJ" 2>/dev/null | awk '/Schemes:/{flag=1; next} flag && NF {gsub(/^[[:space:]]+|[[:space:]]+$/, ""); print; exit}')"
if [[ -z "$SCHEME" ]]; then
  SCHEME="PulpPark_iOS"
fi
CONFIG="$(xcodebuild -list -project "$XCODEPROJ" 2>/dev/null | awk '/Build Configurations:/{flag=1; next} /^$/{flag=0} flag {gsub(/^[[:space:]]+|[[:space:]]+$/, ""); if (tolower($0) == "release") { print; exit }}')"
if [[ -z "$CONFIG" ]]; then
  CONFIG="release"
fi

echo "[4/5] Building unsigned arm64 iOS .app (project=$(basename "$XCODEPROJ"), scheme=$SCHEME, configuration=$CONFIG)..."
DERIVED="$STAGE/derived"
xcodebuild \
  -project "$XCODEPROJ" \
  -scheme "$SCHEME" \
  -configuration "$CONFIG" \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "$DERIVED" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=YES \
  MARKETING_VERSION="$VERSION" \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGN_STYLE=Manual \
  DEVELOPMENT_TEAM="" \
  PROVISIONING_PROFILE_SPECIFIER="" \
  ENABLE_USER_SCRIPT_SANDBOXING=NO \
  build

APP_PATH="$(find "$DERIVED/Build/Products" -maxdepth 3 -name '*.app' | head -n 1)"
if [[ -z "$APP_PATH" || ! -d "$APP_PATH" ]]; then
  echo "Failed to locate compiled .app bundle under $DERIVED/Build/Products" >&2
  find "$DERIVED/Build/Products" -maxdepth 4 || true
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
