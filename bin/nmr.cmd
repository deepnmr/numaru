@echo off
:: numaru-launcher-v1
setlocal DisableDelayedExpansion
@CODEPAGE@
:: Networks that inspect TLS add their certificate to the system store, which Node.js does not read by default.
if not defined NODE_USE_SYSTEM_CA set "NODE_USE_SYSTEM_CA=1"
:: The arguments are not looked at here: a program that starts this file escapes them for cmd twice, and only %%* reads them back as they were meant.
:: No path here names a version: an upgrade writes this file anew while cmd is in it, and with the same text cmd reads on rightly.
"@NODE@" "@ROOT@\libexec\nmr-start.mjs" %*
exit /b %errorlevel%
