#!/bin/sh
# Runs one scenario inside the test container: entry.sh <x11|wayland> <scenario>
# As root it installs the synced files where a normal user cannot change them (the layout
# of an installed numaru), then drops to the unprivileged user `tester` for the scenario.
set -eu
platform=$1
scenario=$2
echo "container: $(. /etc/os-release && echo "$PRETTY_NAME"), cpus usable: $(nproc), affinity: $(taskset -p $$ | sed 's/.*: //'), memory limit: $(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo unknown)"
test "$(nproc)" -le 16

mkdir -p /opt/numaru
cp -r /work /opt/numaru/repo
helper=/opt/numaru/repo/native/screen-helper/linux
tests=/opt/numaru/repo/scripts/screen/linux
find "$helper" "$tests" -name '*.py' -print0 | xargs -0 python3 -m py_compile
echo "py_compile: $(find "$helper" -name '*.py' | wc -l) helper files, $(find "$tests" -name '*.py' | wc -l) test files, $(python3 --version)"
find /opt/numaru -name __pycache__ -prune -exec rm -rf {} +

gcc -O1 -Wall -Wno-unused-parameter -Wno-deprecated-declarations \
  -o /usr/local/bin/numaru-screen-testapp "$tests/testapp.c" $(pkg-config --cflags --libs gtk+-3.0)
cat > /usr/share/applications/numaru-screen-testapp.desktop <<EOF
[Desktop Entry]
Type=Application
Name=Numaru Screen Test
Exec=/usr/local/bin/numaru-screen-testapp
Categories=Utility;
EOF

mkdir -p /run/dbus /run/user/1000 /tmp/numaru-logs /tmp/.X11-unix
chown tester:tester /run/dbus /run/user/1000 /tmp/numaru-logs
chmod 700 /run/user/1000
chmod 1777 /tmp/.X11-unix

case "$scenario" in
x11-images | x11-frame)
  # Xorg with the dummy driver needs root to start; the scenario then uses it as `tester`.
  /usr/lib/xorg/Xorg :98 -config "$tests/xorg-dummy.conf" -noreset -nolisten tcp \
    -logfile /tmp/numaru-logs/xorg-server.log -novtswitch -sharevts >/tmp/numaru-logs/xorg.log 2>&1 &
  ;;
esac

status=0
setpriv --reuid tester --regid tester --init-groups --inh-caps=-all \
  env -i HOME=/home/tester USER=tester LOGNAME=tester XDG_RUNTIME_DIR=/run/user/1000 \
  PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 \
  timeout -k 5 180 python3 -B "$tests/scenarios.py" "$platform" "$scenario" || status=$?
if [ "$status" -ne 0 ] && [ "$status" -ne 77 ]; then
  for log in /tmp/numaru-logs/*.log; do
    echo "--- tail of $log"
    tail -n 8 "$log" | cut -c1-300
  done
fi
exit "$status"
