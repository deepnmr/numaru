# Dedicated Windows desktop tests

Only use these scripts with an isolated, disposable evaluation VM. Setup wipes
**guest disk 0**, enables temporary local auto-logon and starts an interactive,
limited scheduled task. There is no guest NIC, published port, host display,
shared clipboard or guest filesystem mount. The test receiver trusts whoever
can access the VM's serial socket; keep the host working directory private.
Do not connect it to a normal user's Windows installation. The test client
uses a real desktop, including real keystrokes and window activation. Nothing
from the test harness is required on a user's machine.

## Install on a rootless Podman host

Use an empty mode-0700 directory on an x86-64 host with accessible KVM and
CPU IDs 8–15. Include `vm.sh`, `serial.py`, `answer.xml`, `guest.ps1` and
Microsoft's [Server 2022 evaluation ISO](https://go.microsoft.com/fwlink/p/?LinkID=2195280)
only after accepting the evaluation terms. The ISO name and exact SHA-256
used by this setup are checked by `vm.sh`. No key or online account is used.
The tested QEMU image is Ubuntu Base 24.04.4 (amd64) with `qemu-system-x86`,
`qemu-utils`, `genisoimage`, `python3-minimal` and `socat`. Build locally
under the tag `localhost/numaru-screen-1226-win-qemu`. For example, with the
verified official Ubuntu Base tarball in this directory:

```sh
name=numaru-screen-1226-win
taskset -c 8-15 podman import ubuntu-base-24.04.4-base-amd64.tar.gz localhost/$name-base
taskset -c 8-15 podman run --name $name-build --memory 2g localhost/$name-base taskset -c 8-15 bash -ec '
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends qemu-system-x86 qemu-utils genisoimage python3-minimal socat
  apt-get clean'
taskset -c 8-15 podman commit $name-build localhost/$name-qemu
taskset -c 8-15 podman rm $name-build
bash vm.sh install
```

Wait for `taskset -c 8-15 podman exec $name python3 serial.py ready` to report
session 1 and the execution policy. Each readiness request has a bounded
timeout. Server Manager can appear automatically; dismiss its initial windows
in the dedicated VM before testing. Never change the execution policy.

## Run from the numaru checkout

Set `NUMARU_SCREEN_WINDOWS_HOST` to the SSH alias for the rootless host.
`NUMARU_SCREEN_WINDOWS_CONTAINER` defaults to `numaru-screen-1226-win`.
Run one case at a time. `remote.mjs` sends only the helper and test files
and requires both a case-specific PASS receipt and exit 0. The guest first
parses each PowerShell source using the installed Windows PowerShell parser.

```sh
node scripts/screen/os-test.mjs windows win-real-app
node scripts/checklist/run.mjs Y62 Y63 Y64 Y65 Y66 Y68 Y69 Y70 Y71 Y76
# Operator-attended cases; run Y72 last, as it locks the VM.
node scripts/checklist/run.mjs Y67
node scripts/checklist/run.mjs Y72
```

For `node scripts/screen/os-test.mjs windows win-conformance`, attach a
read-only Joliet `tools.iso` containing a verified official x64 Node 22.19+
`node.exe` at the root, `test/screen/conformance.mjs`, `src/core/private-files.ts`
and `src/screen/{schema,wire,transport}.ts`, retaining relative paths. To check
the actual installed command also include `src/screen/backend.ts`,
`src/screen/platform/windows.ts`, `native/screen-helper/windows/helper.ps1`
and `scripts/screen/windows/registry.mjs`. Run the latter with the CD's Node
inside the same limited session. Rebuild the test CD after those sources change.

For the Windows policy and pointer regressions, run these scenarios separately:

```sh
node scripts/screen/os-test.mjs windows win-policy
node scripts/screen/os-test.mjs windows win-click
```

`win-policy` compiles the exact helper definitions for deterministic policy and
scene comparisons, then exercises real display refusal through a separate child.
Package key separation is a unit check, not proof with two installed Store apps.
`win-click` changes focus before typing and sends one approved button click.

To refresh media without overwriting `tools.iso`, put `refresh.sh` in the
private VM workspace. With the VM running, pipe a tar archive containing its
listed files to `bash refresh.sh` in that workspace. It checks the pinned Node
runtime and refuses an existing output. After clean shutdown, use
`NUMARU_SCREEN_WINDOWS_MEDIA=tools-win63.iso bash vm.sh resume` for the new CD.
The normal `resume` continues to select the original CD.

Y67 and Y72 require an operator at the VM console. Keep UAC enabled and
verify the expected prompt before approving it. Never send blind input.

- `win-uipi`: the limited process requests elevation for the newly compiled
  `IntegrityReceiver.exe` only. It creates a window with input counters,
  records its unchanged value, and checks its counters after the observation.
- `win-desktop`: the limited helper must refuse requests while the actual
  Windows PowerShell UAC prompt for `session.ps1` is visible. Leave the prompt
  up for those checks before approving. The administrator starts and removes a
  triggerless SYSTEM task running the same helper in session 0. The final check
  locks the workstation. Shut down via ACPI and resume to use auto-logon again.
  Only an isolated test VM with a trusted checkout and no other users is safe
  for this procedure. There is no policy change and no unattended UAC approval.

One display cannot establish mixed-scale or negative-origin behavior. The VM
also cannot safely force an OS release failure. Those cases explicitly report
NOT-VERIFIED and nonzero, even when individual subchecks succeed.
Foreground denial uses a minimized target. Background tests use a non-activating
WPF palette and Notepad's native Find editor rather than a focus-stealing
Invoke provider. A click in the test setup is restricted to the new test app.

## Shutdown and resume

```sh
printf 'system_powerdown\n' | taskset -c 8-15 podman exec -i $name socat -t 1 - UNIX-CONNECT:/work/monitor.sock
timeout 110 taskset -c 8-15 podman wait $name
taskset -c 8-15 podman rm $name
# After successful installation and shutdown remove answer.iso (contains an
# ephemeral local password) and the installer. To resume the retained disk:
bash vm.sh resume
```

The helper runs once per screen session with a fixed `-NoProfile -NonInteractive
-File` command. If the execution or language policy prevents running the script
or Add-Type, it is unavailable. There is no automatic policy change. A source
change requires updating the pin in `src/screen/platform/windows.ts` and
repeating the real desktop checks. Do not infer ARM64 support from x64 results.
