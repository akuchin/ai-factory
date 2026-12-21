#!/bin/sh
set -eu
exec 9>{{TOOLS_DIR}}/.factory-lock
flock 9
mkdir -p {{TOOLS_PROJECT}}
cd {{TOOLS_PROJECT}}
printf "%s" "$FACTORY_TOOLS" > mise.toml
printf "%s" "$FACTORY_TOOLS_LOCK" > mise.lock
mise install >&2
for t in "$@"; do
  p=$(mise where "$t")
  d={{TOOLS_OUT}}/$(dirname "${p#{{TOOLS_DIR}}/}")
  mkdir -p "$d"
  case "$t" in
    rust|core:rust)
      v=$(basename "$p")
      tc=""
      for c in {{TOOLS_DIR}}/rustup/toolchains/"$v"-*; do [ -d "$c" ] && tc="$c" && break; done
      if [ -z "$tc" ]; then echo "Cannot find the Rust toolchain $v in the tool cache." >&2; exit 1; fi
      mkdir -p {{TOOLS_OUT}}/rustup/toolchains {{TOOLS_OUT}}/cargo
      cp -a "$tc" {{TOOLS_OUT}}/rustup/toolchains/
      rm -rf "{{TOOLS_OUT}}/rustup/toolchains/$(basename "$tc")/share/doc"
      cp -a {{TOOLS_DIR}}/rustup/settings.toml {{TOOLS_OUT}}/rustup/
      cp -a {{TOOLS_DIR}}/cargo/bin {{TOOLS_OUT}}/cargo/
      cp -a "$p" "$d/"
      ;;
    *)
      cp -a "$p" "$d/"
      for l in "$(dirname "$p")"/*; do
        if [ -L "$l" ] && [ "$(readlink -f "$l")" = "$p" ]; then cp -a "$l" "$d/"; fi
      done
      ;;
  esac
done
chown -R {{AGENT_UID}}:{{AGENT_UID}} {{TOOLS_OUT}}
path=$(mise bin-paths | paste -sd: -)
case "$(uname -m)" in x86_64) platform=linux-x64 ;; aarch64) platform=linux-arm64 ;; *) platform=$(uname -m) ;; esac
mise env --json | jq -c --arg path "$path" --arg platform "$platform" '{path: $path, platform: $platform, env: del(.PATH)}'
