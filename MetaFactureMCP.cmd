@echo off
setlocal
"%~dp0runtime\node.exe" "%~dp0mf-cli.cjs" %*
exit /b %ERRORLEVEL%
