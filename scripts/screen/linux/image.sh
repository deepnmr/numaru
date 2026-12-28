#!/bin/sh
# Builds the test image on a rootless Podman host. Run by remote.mjs inside the remote test
# folder: sh work/scripts/screen/linux/image.sh
# Needs: NAME (prefix of every image and container), CPUS (taskset list), MEMORY (podman).
# CPU use is pinned with taskset because rootless cgroups may not delegate the cpu controller;
# the build prints nproc and the affinity mask from inside the container as proof.
# Packages are installed only inside the container. Nothing on the host is changed.
set -eu
: "${NAME:?}" "${CPUS:?}" "${MEMORY:?}"
test "$(podman info --format '{{.Host.Security.Rootless}}')" = true
for image in "$NAME-base" "$NAME-tests"; do
  if podman image exists "$image"; then echo "image $image already exists" >&2; exit 1; fi
done
if podman container exists "$NAME-install"; then echo "container $NAME-install exists" >&2; exit 1; fi

fetch() { # fetch <file> <sha256> <url>
  if [ ! -f "$1" ]; then curl -fsS --max-time 300 -o "$1" "$3"; fi
  echo "$2  $1" | sha256sum -c -
}
base=ubuntu-base-24.04.4-base-amd64.tar.gz
node=node-v22.24.0-linux-x64.tar.xz
fetch "$base" c1e67ef7b17a6300e136118bd1dc04725009cb376c1aad10abcf8cd453628d58 \
  "https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/$base"
fetch "$node" d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2 \
  "https://nodejs.org/dist/v22.24.0/$node"

podman import -q "$base" "$NAME-base"
taskset -c "$CPUS" podman run --name "$NAME-install" --memory "$MEMORY" --pids-limit 512 \
  --env DEBIAN_FRONTEND=noninteractive -v "$PWD/$node:/tmp/node.tar.xz:ro,Z" \
  "$NAME-base" taskset -c "$CPUS" /bin/sh -ec '
  echo "cpus usable: $(nproc)"
  taskset -p $$
  test "$(nproc)" -le 16
  apt-get update -q
  apt-get install -y -q --no-install-recommends \
    python3 python3-gi gir1.2-atspi-2.0 gir1.2-gtk-3.0 at-spi2-core libatk-adaptor \
    dbus-daemon dbus-bin dbus-x11 python3-dbus python3-xlib python3-pil \
    xvfb xserver-xorg-core xserver-xorg-video-dummy openbox picom xauth \
    x11-xserver-utils x11-utils libx11-6 libxtst6 libxrandr2 libxcomposite1 libxres1 \
    sway xdg-desktop-portal xdg-desktop-portal-wlr \
    mousepad fonts-dejavu-core adwaita-icon-theme \
    gcc libc6-dev libgtk-3-dev pkg-config \
    openssh-server openssh-client strace xz-utils util-linux
  apt-get clean
  rm -rf /var/lib/apt/lists/*
  mkdir /opt/node
  tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1
  /opt/node/bin/node --version
  useradd --create-home --uid 1000 --shell /bin/sh tester
  dpkg-query -W
'
podman commit -q "$NAME-install" "$NAME-tests"
podman rm "$NAME-install"
podman images --format '{{.Repository}} {{.ID}} {{.Size}}'
