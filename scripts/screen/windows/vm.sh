#!/bin/bash
# Run in a private, empty workspace on a rootless Podman host after building
# the image documented in README.md. No guest network or host display.
set -eu
umask 077
name=numaru-screen-1226-win
image=localhost/$name-qemu
cores=${NUMARU_SCREEN_WINDOWS_CPUS:-8-15}
case "$cores" in *[!0-9-]*) exit 2;; esac
pod() { taskset -c "$cores" podman "$@"; }
[ "$(pod info --format '{{.Host.Security.Rootless}}')" = true ]
[ -r /dev/kvm ] && [ -w /dev/kvm ]
args=(--memory=14g --network=none --device=/dev/kvm -v "$PWD:/work:Z" -w /work)
disks=()
case ${1:-resume} in
  install)
    [ ! -e desktop.qcow2 ]
    echo "3e4fa6d8507b554856fc9ca6079cc402df11a8b79344871669f0251535255325  SERVER_EVAL_x64FRE_en-us.iso" | sha256sum -c -
    pod run --rm "${args[@]}" --name "$name-init" "$image" taskset -c "$cores" bash -ec '
      mkdir answer
      trap "rm -f answer/autounattend.xml answer/guest.ps1; rmdir answer" EXIT
      sed "s/LOCAL_PASSWORD/Local!9$(od -An -N24 -tx1 /dev/urandom | tr -dc 0-9a-f)/g" answer.xml > answer/autounattend.xml
      cp guest.ps1 answer
      genisoimage -quiet -J -R -o answer.iso answer
      qemu-img create -f qcow2 desktop.qcow2 42G'
    disks=(-drive file=SERVER_EVAL_x64FRE_en-us.iso,media=cdrom,index=2,readonly=on -drive file=answer.iso,index=3,media=cdrom,readonly=on -boot order=c,once=d)
    ;;
  resume)
    test -f desktop.qcow2
    disks=(-boot order=c)
    media=${NUMARU_SCREEN_WINDOWS_MEDIA:-tools.iso}
    case "$media" in tools.iso|tools-win63.iso) ;; *) exit 2;; esac
    if test -f "$media"; then disks+=(-drive "file=$media,index=2,media=cdrom,readonly=on"); fi
    ;;
  *) exit 2;;
esac
pod run -d --name "$name" "${args[@]}" "$image" taskset -c "$cores" qemu-system-x86_64 \
    -accel kvm -cpu host -smp 6 -m 10G -rtc base=localtime -nic none -display none -vga std \
    -monitor unix:monitor.sock,server=on,wait=off -serial unix:serial.sock,server=on,wait=off \
    -drive file=desktop.qcow2,index=0,format=qcow2 "${disks[@]}"
pod exec "$name" taskset -pc 1
