@echo off
rem Pilot installer for Windows. Safe to run again, e.g. to add another profile or browser.
where node >nul 2>nul || (echo Node.js is missing. Install it from https://nodejs.org ^(LTS^), then run this again.& exit /b 1)
rem On one line: an update replaces this file while it runs.
node "%~dp0install.mjs" %* && exit /b 0 || exit /b 1
