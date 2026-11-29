@echo off
title Survey Showdown Live Server
cd /d "%~dp0"
echo Starting Survey Showdown Live...
start "" http://localhost:3000
node server.js
pause

