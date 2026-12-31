@echo off
rem Pilot installer for Windows. Safe to run again, e.g. to add another profile or browser.
where node >nul 2>nul || (echo Node.js is missing. Install it from https://nodejs.org ^(LTS^), then run this again.& exit /b 1)
node "%~dp0install.mjs" %*
