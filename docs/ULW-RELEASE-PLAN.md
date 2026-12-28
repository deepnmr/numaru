# Numaru 0.1.2 release plan

## Goal
Ship portable ULW procedures and an explicit per-process YOLO convenience mode in a reproducible npm package. Keep engine permission denies, private-file protection, redaction, project trust and external-action safety boundaries intact. No blanket permission rewrites.

## Steps
1. Add the seven native-tool ULW skills to source; correct evidence instructions to use a valid .numaru/plans plan before calling the evidence tool.
2. Register portable ULW slash commands through the skills feature, without machine-specific prompt paths.
3. Add --yolo opt-in, visible startup warning, and scoped approval shortcuts for plan execution, permission-checked task merges, background input and monitor restoration. Do not persist the mode or modify engine security settings. Existing engine ask/deny rules still apply.
4. Bump package/layer to 0.1.2; document installation, workflow differences and YOLO limits.
5. Run baseline and changed-area tests, diagnostics, full tests/typechecks and bundle validation. Build both managed and npm packages with the verified mitdol 0.1.2 archive; install in a fresh owned HOME and test real CLI help/version/doctor.
6. Install the managed update locally. Publish npm only if authorized authentication is available. Current npm whoami returned E401; no git remote is configured, so do not invent a push target. If authentication remains unavailable, deliver packages/checksums and a precise publication blocker.

## Verification
- All seven commands are registered and send the selected skill body plus request through the current session without invoking a model in tests.
- Missing skills produce errors; plain invocation remains unchanged; --yolo is false by default, visible when enabled, and does not weaken deny checks.
- Existing tests remain green or pre-existing failures are recorded separately. Capture actual test and fresh-install output.
- npm package contains the release and pinned engine and no credentials/local absolute skill paths. Public publish is never claimed without registry confirmation.
