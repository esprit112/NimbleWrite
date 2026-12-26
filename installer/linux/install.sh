#!/usr/bin/env bash
# NimbleWrite installer for Linux.
#
#   ./install.sh               install for you only, no admin rights needed (~/.local/lib/nimblewrite)
#   sudo ./install.sh --system install for everyone on this computer (/opt/nimblewrite)
#   ./install.sh --uninstall   remove it again (asks before deleting your documents; --purge deletes them, --keep-data keeps them)
#
# Other options: --prefix DIR (install somewhere else), --no-launch (don't open NimbleWrite afterwards), --yes (don't ask).
# Running a newer installer upgrades the copy that's there and keeps your documents, settings and key.
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SELF="$SRC_DIR/$(basename "${BASH_SOURCE[0]}")"
MANIFEST=.install-manifest

say() { printf '%s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() {
  printf 'NimbleWrite installer: %s\n' "$*" >&2
  exit 1
}

usage() { sed -n '2,10p' "$SELF" | sed 's/^# \{0,1\}//'; }

# Yes/no question; the default is No, and with no terminal (or --yes) the default answer is used.
ask() {
  local reply
  if [[ "$ASSUME_YES" == 1 || ! -t 0 ]]; then return 1; fi
  read -r -p "$1 [y/N] " reply || return 1
  [[ "$reply" =~ ^[Yy]([Ee][Ss])?$ ]]
}

# The folders a mode installs into (system mode uses /usr/local, like other software not from the package manager).
set_layout() {
  if [[ "$MODE" == system ]]; then
    DEFAULT_APP_DIR=/opt/nimblewrite
    BIN_DIR=/usr/local/bin
    SHARE_DIR=/usr/local/share
  else
    DEFAULT_APP_DIR="$HOME/.local/lib/nimblewrite"
    BIN_DIR="$HOME/.local/bin"
    SHARE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
  fi
  APP_DIR="${PREFIX:-$DEFAULT_APP_DIR}"
  APPS_DIR="$SHARE_DIR/applications"
  ICONS_DIR="$SHARE_DIR/icons/hicolor"
}

# Desktop-entry Exec values are quoted, with ", `, $ and \ escaped and % doubled (Desktop Entry spec, "The Exec key").
desktop_quote() {
  # Quoted patterns and replacements are literal in every bash version (backslashes in unquoted ones aren't).
  local s=$1 bs='\'
  s=${s//"$bs"/"$bs$bs$bs$bs"}
  s=${s//'"'/"$bs$bs"'"'}
  s=${s//'`'/"$bs$bs"'`'}
  s=${s//'$'/"$bs$bs"'$'}
  s=${s//'%'/'%%'}
  printf '"%s"' "$s"
}

is_nimblewrite_dir() { [[ -f "$1/VERSION" ]] && grep -q '^NimbleWrite ' "$1/VERSION"; }

# Stops every NimbleWrite server running from this install (as root in system mode, that includes other users').
stop_servers() {
  local dir=$1 proc exe pid stopped=()
  for proc in /proc/[0-9]*; do
    exe="$(readlink "$proc/exe" 2>/dev/null || true)"
    [[ "$exe" == "$dir/server/node" || "$exe" == "$dir/server/node (deleted)" ]] || continue
    pid=${proc#/proc/}
    kill "$pid" 2>/dev/null && stopped+=("$pid")
  done
  ((${#stopped[@]})) || return 0
  local i p alive
  for ((i = 0; i < 20; i++)); do
    alive=0
    for p in "${stopped[@]}"; do kill -0 "$p" 2>/dev/null && alive=1; done
    ((alive)) || break
    sleep 0.25
  done
  for p in "${stopped[@]}"; do kill -9 "$p" 2>/dev/null || true; done
  say "Stopped the running NimbleWrite server."
}

refresh_desktop() {
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q "$APPS_DIR" 2>/dev/null || true
  touch "$ICONS_DIR" 2>/dev/null || true
  command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -t -f "$ICONS_DIR" 2>/dev/null || true
}

install_app() {
  local payload="$SRC_DIR/app"
  is_nimblewrite_dir "$payload" || die "run this from the unpacked NimbleWrite folder (it needs the app/ folder beside install.sh)."
  local version arch machine
  read -r _ version arch <"$payload/VERSION"
  machine="$(uname -m)"
  case "$arch:$machine" in
    linux-x64:x86_64 | linux-x64:amd64 | linux-arm64:aarch64 | linux-arm64:arm64) ;;
    *) die "this package is for $arch, but this computer is $machine. Download the matching NimbleWrite package." ;;
  esac
  # The bundled Node.js needs glibc 2.28 or later (most distributions since 2019; not Alpine/musl).
  if ! "$payload/server/node" --version >/dev/null 2>&1; then
    die "the bundled Node.js runtime can't run on this system (it needs glibc 2.28 or later)."
  fi

  # Node.js refuses to load a program from a path with a backslash in it (ERR_INVALID_MODULE_SPECIFIER).
  [[ "$APP_DIR" != *\\* ]] || die "the install folder can't contain a backslash (\\). Choose another folder with --prefix."
  if [[ -e "$APP_DIR" ]] && ! is_nimblewrite_dir "$APP_DIR"; then
    [[ -d "$APP_DIR" && -z "$(ls -A "$APP_DIR")" ]] || die "$APP_DIR already exists and isn't a NimbleWrite install. Choose another folder with --prefix."
  fi
  local previous=''
  if is_nimblewrite_dir "$APP_DIR"; then
    previous="$(cut -d' ' -f2 "$APP_DIR/VERSION")"
    say "Upgrading NimbleWrite $previous to $version in $APP_DIR"
    stop_servers "$APP_DIR"
  else
    say "Installing NimbleWrite $version in $APP_DIR"
  fi

  # Copy beside the old copy first, then swap, so a failed copy never leaves a broken install.
  local parent new old
  parent="$(dirname "$APP_DIR")"
  mkdir -p "$parent"
  new="$(mktemp -d "$parent/.nimblewrite-new.XXXXXX")"
  old="$parent/.nimblewrite-old.$$"
  trap "rm -rf $(printf %q "$new")" EXIT
  cp -R "$payload/." "$new/"
  cp "$SELF" "$new/install.sh"
  chmod 755 "$new" "$new/install.sh" "$new/bin/nimblewrite" "$new/server/node"
  [[ "$MODE" == system ]] && chown -R root:root "$new" 2>/dev/null || true
  if [[ -e "$APP_DIR" ]]; then mv "$APP_DIR" "$old"; fi
  mv "$new" "$APP_DIR"
  trap - EXIT
  rm -rf "$old"

  # Command, app-menu entry and icons.
  local created=()
  mkdir -p "$BIN_DIR" "$APPS_DIR"
  ln -sfn "$APP_DIR/bin/nimblewrite" "$BIN_DIR/nimblewrite"
  created+=("bin $BIN_DIR/nimblewrite")
  local exec
  exec="$(desktop_quote "$APP_DIR/bin/nimblewrite")"
  cat >"$APPS_DIR/nimblewrite.desktop" <<EOF
[Desktop Entry]
Type=Application
Version=1.5
Name=NimbleWrite
GenericName=Writing Assistant
Comment=AI writing assistant powered by NVIDIA NIM
Exec=$exec
TryExec=$APP_DIR/bin/nimblewrite
Icon=nimblewrite
Terminal=false
Categories=Office;WordProcessor;TextTools;
Keywords=grammar;spelling;proofreading;paraphrase;writing;AI;
StartupNotify=false
Actions=stop;

[Desktop Action stop]
Name=Stop NimbleWrite
Exec=$exec --stop
EOF
  chmod 644 "$APPS_DIR/nimblewrite.desktop"
  created+=("desktop $APPS_DIR/nimblewrite.desktop")
  local icon size
  for icon in "$APP_DIR"/share/icons/hicolor/*/apps/nimblewrite.*; do
    size="$(basename "$(dirname "$(dirname "$icon")")")"
    mkdir -p "$ICONS_DIR/$size/apps"
    cp "$icon" "$ICONS_DIR/$size/apps/"
    chmod 644 "$ICONS_DIR/$size/apps/$(basename "$icon")"
    created+=("icon $ICONS_DIR/$size/apps/$(basename "$icon")")
  done
  {
    printf 'mode %s\n' "$MODE"
    printf '%s\n' "${created[@]}"
  } >"$APP_DIR/$MANIFEST"
  refresh_desktop

  say ""
  say "NimbleWrite $version is installed. Open it from your app menu, or run: nimblewrite"
  if [[ "$MODE" == user ]] && [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
    say "($BIN_DIR isn't on your PATH yet, so until you sign in again use: $BIN_DIR/nimblewrite)"
  fi
  if [[ -z "$previous" ]]; then
    say "On first run, add your NVIDIA API key (free at https://build.nvidia.com) in Settings → NVIDIA API key."
  fi
  say "To uninstall: nimblewrite --uninstall"

  # Like the Windows installer, start it straight away, unless this is a root/system install or there's no desktop.
  if [[ "$LAUNCH" == 1 && "$MODE" == user && ( -n "${DISPLAY:-}" || -n "${WAYLAND_DISPLAY:-}" ) ]]; then
    "$APP_DIR/bin/nimblewrite" || true
  fi
}

uninstall_app() {
  is_nimblewrite_dir "$APP_DIR" || die "NimbleWrite isn't installed in $APP_DIR (use --prefix, or --system for an all-users copy)."
  [[ -f "$APP_DIR/$MANIFEST" ]] || die "$APP_DIR has no install manifest, so it wasn't installed by this installer. Remove it by hand."
  local installed_mode
  installed_mode="$(awk '$1 == "mode" { print $2 }' "$APP_DIR/$MANIFEST")"
  if [[ "$installed_mode" == system && $EUID -ne 0 ]]; then die "this copy is installed for all users: run sudo $APP_DIR/install.sh --uninstall --system"; fi
  say "Removing NimbleWrite $(cut -d' ' -f2 "$APP_DIR/VERSION") from $APP_DIR"
  stop_servers "$APP_DIR"
  local kind path
  while read -r kind path; do
    case "$kind" in
      bin) [[ -L "$path" && "$(readlink "$path")" == "$APP_DIR/"* ]] && rm -f "$path" ;;
      desktop) [[ -f "$path" ]] && grep -qF "TryExec=$APP_DIR/bin/nimblewrite" "$path" && rm -f "$path" ;;
      icon) [[ "$path" == */icons/hicolor/*/apps/nimblewrite.* ]] && rm -f "$path" ;;
    esac || true
  done <"$APP_DIR/$MANIFEST"
  rm -rf "$APP_DIR"
  refresh_desktop
  say "NimbleWrite is uninstalled."

  # Documents, settings and the key belong to each person, so a system uninstall leaves them in everyone's home folder.
  local config="${XDG_CONFIG_HOME:-$HOME/.config}/NimbleWrite"
  local data="${XDG_DATA_HOME:-$HOME/.local/share}/NimbleWrite"
  local state="${XDG_STATE_HOME:-$HOME/.local/state}/NimbleWrite"
  if [[ "$installed_mode" == system ]]; then
    say "Each person's documents, settings and key stay in their own home folder (~/.local/share/NimbleWrite, ~/.config/NimbleWrite)."
    return 0
  fi
  local present=()
  local d
  for d in "$config" "$data" "$state"; do [[ -e "$d" ]] && present+=("$d"); done
  ((${#present[@]})) || return 0
  local purge=$PURGE
  if [[ "$purge" == ask ]]; then
    if ask "Also delete your NimbleWrite documents, settings and saved NVIDIA key?"; then purge=1; else purge=0; fi
  fi
  if [[ "$purge" == 1 ]]; then
    rm -rf "${present[@]}"
    say "Deleted your documents, settings and key."
  else
    say "Kept your documents, settings and key in: ${present[*]}"
  fi
}

main() {
  MODE='' PREFIX='' ACTION=install LAUNCH=1 ASSUME_YES=0 PURGE=ask REMOVE_SELF=0
  while (($#)); do
    case "$1" in
      --user) MODE=user ;;
      --system) MODE=system ;;
      --prefix) [[ $# -ge 2 ]] || die "--prefix needs a folder"; PREFIX="$(realpath -m "$2")"; shift ;;
      --prefix=*) PREFIX="$(realpath -m "${1#*=}")" ;;
      --uninstall) ACTION=uninstall ;;
      --purge) PURGE=1 ;;
      --keep-data) PURGE=0 ;;
      --no-launch) LAUNCH=0 ;;
      --yes | -y) ASSUME_YES=1 ;;
      --remove-self) REMOVE_SELF=1 ;;
      --help | -h) usage; exit 0 ;;
      *) die "unknown option $1 (try --help)" ;;
    esac
    shift
  done
  if ((REMOVE_SELF)); then trap 'rm -f "$SELF"' EXIT; fi
  # An uninstall through `nimblewrite --uninstall` names the folder; its manifest says how it was installed.
  if [[ -z "$MODE" && -n "$PREFIX" && -f "$PREFIX/$MANIFEST" ]]; then MODE="$(awk '$1 == "mode" { print $2 }' "$PREFIX/$MANIFEST")"; fi
  if [[ -z "$MODE" ]]; then
    if [[ $EUID -eq 0 ]]; then
      MODE=system
      say "Running as root, so installing for all users (use --user to install into root's own home folder)."
    else
      MODE=user
    fi
  fi
  if [[ "$MODE" == system && $EUID -ne 0 ]]; then
    if [[ "$ACTION" == uninstall ]]; then die "this copy is installed for all users, so removing it needs admin rights: run sudo ${PREFIX:-/opt/nimblewrite}/install.sh --uninstall --system"; fi
    die "installing for all users needs admin rights: run sudo $0 --system"
  fi
  [[ "$MODE" == user && $EUID -eq 0 && -n "${SUDO_USER:-}" ]] && warn "installing into root's home folder; run without sudo to install for $SUDO_USER."
  set_layout
  if [[ "$ACTION" == uninstall ]]; then uninstall_app; else install_app; fi
}

# The whole script is read before it runs, so uninstalling can delete the folder this file is in.
main "$@"
exit
