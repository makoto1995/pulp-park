#!/usr/bin/env bash
set -euo pipefail

# Build a portable x86_64 AppImage (Type 2) for the Pure-Rust Tauri v2 desktop app.
# Usage:
#   bash clients/web/scripts/build-tauri-appimage.sh [--skip-build] [--bin /path/to/PulpPark] [--out-dir /path/to/out]

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
APP_ID="io.pulppark.app"
APP_NAME="PulpPark"
SKIP_BUILD=0
BIN_PATH=""
OUT_DIR="$REPO_ROOT/test/release"
APPIMAGETOOL_BIN="${APPIMAGETOOL:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-build) SKIP_BUILD=1; shift ;;
    --bin) BIN_PATH="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --appimagetool) APPIMAGETOOL_BIN="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

VERSION="$(sed -n 's/^version = "\([^"]*\)"$/\1/p' "$REPO_ROOT/clients/web/src-tauri/Cargo.toml" | head -n 1)"
if [[ -z "$VERSION" ]]; then
  echo "Failed to read version from clients/web/src-tauri/Cargo.toml" >&2
  exit 1
fi

ARCH="$(uname -m)"
if [[ "$ARCH" != "x86_64" && "$ARCH" != "aarch64" ]]; then
  echo "Unsupported architecture for AppImage: $ARCH" >&2
  exit 1
fi

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "[1/4] Building $APP_NAME ($VERSION) for Linux ($ARCH)..."
  (
    cd "$REPO_ROOT"
    cargo build --locked --manifest-path clients/web/src-tauri/Cargo.toml --profile desktop -p pulp-park-tauri
  )
fi

if [[ -z "$BIN_PATH" ]]; then
  TARGET_DIR="${CARGO_TARGET_DIR:-$REPO_ROOT/target}"
  BIN_PATH="$TARGET_DIR/desktop/$APP_NAME"
fi
if [[ ! -x "$BIN_PATH" ]]; then
  echo "Compiled binary not found or not executable: $BIN_PATH" >&2
  exit 1
fi

if [[ -z "$APPIMAGETOOL_BIN" ]]; then
  if [[ -x "/opt/appimagetool/squashfs-root/AppRun" ]]; then
    APPIMAGETOOL_BIN="/opt/appimagetool/squashfs-root/AppRun"
  elif command -v appimagetool >/dev/null 2>&1; then
    APPIMAGETOOL_BIN="$(command -v appimagetool)"
  else
    echo "appimagetool not found. Install appimagetool or set APPIMAGETOOL=/path/to/appimagetool" >&2
    exit 1
  fi
fi

STAGE="$(mktemp -d)"
trap 'rm -rf -- "$STAGE"' EXIT
APPDIR="$STAGE/${APP_NAME}.AppDir"

echo "[2/4] Assembling AppDir at $APPDIR..."
install -d "$APPDIR/usr/bin" "$APPDIR/usr/lib" \
  "$APPDIR/usr/share/applications" \
  "$APPDIR/usr/share/icons/hicolor/32x32/apps" \
  "$APPDIR/usr/share/icons/hicolor/128x128/apps" \
  "$APPDIR/usr/share/icons/hicolor/256x256/apps" \
  "$APPDIR/usr/share/icons/hicolor/512x512/apps"

install -Dm755 "$BIN_PATH" "$APPDIR/usr/bin/$APP_NAME"
if command -v strip >/dev/null 2>&1; then
  strip --strip-unneeded "$APPDIR/usr/bin/$APP_NAME" || true
fi

ICONS_DIR="$REPO_ROOT/clients/web/src-tauri/icons"
install -Dm644 "$ICONS_DIR/32x32.png" "$APPDIR/usr/share/icons/hicolor/32x32/apps/${APP_ID}.png"
install -Dm644 "$ICONS_DIR/128x128.png" "$APPDIR/usr/share/icons/hicolor/128x128/apps/${APP_ID}.png"
install -Dm644 "$ICONS_DIR/128x128@2x.png" "$APPDIR/usr/share/icons/hicolor/256x256/apps/${APP_ID}.png"
install -Dm644 "$ICONS_DIR/icon.png" "$APPDIR/usr/share/icons/hicolor/512x512/apps/${APP_ID}.png"
install -Dm644 "$ICONS_DIR/icon.png" "$APPDIR/${APP_ID}.png"
ln -sf "${APP_ID}.png" "$APPDIR/.DirIcon"

cat > "$APPDIR/${APP_ID}.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=PulpPark
Comment=Local content workbench and source browser
Exec=PulpPark %U
Icon=${APP_ID}
Terminal=false
Categories=Graphics;Viewer;
StartupNotify=true
StartupWMClass=PulpPark
EOF
install -Dm644 "$APPDIR/${APP_ID}.desktop" "$APPDIR/usr/share/applications/${APP_ID}.desktop"
if command -v desktop-file-validate >/dev/null 2>&1; then
  desktop-file-validate "$APPDIR/${APP_ID}.desktop"
fi

# Bundle only optional desktop-tray helper libraries that some Linux distros omit.
# Core system libraries (glibc, gtk3, webkit2gtk-4.1, glib, cairo, pango, mesa/GL, openssl)
# MUST come from the host OS per AppImage portability guidelines.
OPTIONAL_LIBS_REGEX='^(libayatana-appindicator3|libayatana-ido3|libayatana-indicator3|libdbusmenu-glib|libdbusmenu-gtk3|libappindicator3)\.so'
while IFS= read -r lib_path; do
  [[ -n "$lib_path" && -f "$lib_path" ]] || continue
  base="$(basename "$lib_path")"
  if [[ "$base" =~ $OPTIONAL_LIBS_REGEX ]]; then
    cp -L "$lib_path" "$APPDIR/usr/lib/$base"
  fi
done < <(ldd "$APPDIR/usr/bin/$APP_NAME" | awk '/=> \// {print $3}')

if command -v patchelf >/dev/null 2>&1; then
  patchelf --set-rpath '$ORIGIN/../lib' "$APPDIR/usr/bin/$APP_NAME" || true
  for bundled in "$APPDIR/usr/lib/"*.so*; do
    [[ -f "$bundled" ]] || continue
    patchelf --set-rpath '$ORIGIN' "$bundled" || true
  done
fi

cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
SELF="$(readlink -f "$0")"
HERE="${SELF%/*}"
export APPDIR="${APPDIR:-$HERE}"
export PATH="$HERE/usr/bin:$PATH"
if [[ -d "$HERE/usr/lib" ]]; then
  export LD_LIBRARY_PATH="$HERE/usr/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
exec "$HERE/usr/bin/PulpPark" "$@"
EOF
chmod 755 "$APPDIR/AppRun"

mkdir -p "$OUT_DIR"
OUT_FILE="$OUT_DIR/${APP_NAME}-${VERSION}-linux-${ARCH}.AppImage"

echo "[3/4] Packaging AppImage via $APPIMAGETOOL_BIN..."
ARCH="$ARCH" APPIMAGE_EXTRACT_AND_RUN=1 "$APPIMAGETOOL_BIN" --no-appstream "$APPDIR" "$OUT_FILE"
chmod 755 "$OUT_FILE"

echo "[4/4] Computing SHA-256..."
(
  cd "$OUT_DIR"
  sha256sum "$(basename "$OUT_FILE")" > "$(basename "$OUT_FILE").sha256"
)
ls -lh "$OUT_FILE" "$OUT_FILE.sha256"
cat "$OUT_FILE.sha256"
