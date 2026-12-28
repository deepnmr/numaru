#!/bin/bash
# Build a second, offline test CD. Run inside the dedicated VM workspace.
# Stdin: a tar archive of only the listed helper and conformance files.
set -euo pipefail
umask 077
name=numaru-screen-1226-win
pod() { taskset -c 8-15 podman "$@"; }
[ "$(pod info --format '{{.Host.Security.Rootless}}')" = true ]
[ -f tools.iso ] && [ ! -e tools-win63.iso ] || exit 2
files=(test/screen/conformance.mjs src/core/private-files.ts src/screen/{schema,wire,transport,backend}.ts
       src/screen/platform/windows.ts native/screen-helper/windows/helper.ps1 scripts/screen/windows/registry.mjs)
mkdir -m700 stage-win63
cleanup() {
    for file in "${files[@]}" node.exe; do rm -f "stage-win63/$file"; done
    rmdir stage-win63/{native/screen-helper/windows,native/screen-helper,native,scripts/screen/windows,scripts/screen,scripts,src/screen/platform,src/screen,src/core,src,test/screen,test} stage-win63
}
trap cleanup EXIT
tar xf - -C stage-win63 "${files[@]}"
pod exec "$name" taskset -c 8-15 bash -ec '
    isoinfo -J -i tools.iso -x /node.exe > stage-win63/node.exe
    echo "995a3fb3cefad590cd3f4b321532a4b9582fb9c6575320ed2e3e894caac3e362  stage-win63/node.exe" | sha256sum -c -
    genisoimage -quiet -J -R -o tools-win63.iso stage-win63
    sha256sum tools.iso tools-win63.iso stage-win63/native/screen-helper/windows/helper.ps1'
chmod 600 tools-win63.iso
