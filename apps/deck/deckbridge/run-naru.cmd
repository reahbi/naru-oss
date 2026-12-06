@echo off
rem naru: patched DeckBridge 0.22.0 (strip drawn on the BGPIC background layer).
rem Stops the stock DeckBridge, then runs the patched bundle with the stock native libs.
rem WebUI on 39861 (beside naru's deck link 39860; 3000 is every dev server's port).
rem Start it with run-naru-hidden.vbs: closing a console window stops it.
taskkill /f /im deckbridge-tray.exe >nul 2>&1
taskkill /f /im deckbridge.exe >nul 2>&1
taskkill /f /im tjs.exe >nul 2>&1
timeout /t 2 /nobreak >nul
rem The stock DeckBridge unpacks its native libs into %LOCALAPPDATA%\deckbridge\native-<hash>; use whichever is there.
for /d %%D in ("%LOCALAPPDATA%\deckbridge\native-*") do set "NATIVE=%%D"
set DECKBRIDGE_NATIVE_LIB=%NATIVE%\libdeckbridge_native.dll
set HIDAPI_LIB=%NATIVE%\libhidapi.dll
if "%DECKBRIDGE_STRIP_BG%"=="" set DECKBRIDGE_STRIP_BG=0,20,2
rem No vibration on presses (N4 Pro QUCMD, sent on every connect); set it to on to bring it back.
if "%DECKBRIDGE_VIBRATION%"=="" set DECKBRIDGE_VIBRATION=off
rem Knob LED rings dark (N4 Pro LBLIG 0 + SETLB black, on connect and each keep-alive); unset to bring them back.
if "%DECKBRIDGE_KNOB_LEDS%"=="" set DECKBRIDGE_KNOB_LEDS=off
rem Ten keys (5x2) only when the Elgato app is widened at launch by the startup version.dll (Hellgato).
if exist "C:\Program Files\Elgato\StreamDeck\version.dll" if exist "C:\Program Files\Elgato\StreamDeck\HellgatoStartup.plan" set DECKBRIDGE_TEN_KEYS=1
cd /d %~dp0
"%~dp0tjs.exe" run dist\bundle.js run --bind 127.0.0.1 --webui-port 39861 --no-daily-ping > "%~dp0naru-run.log" 2>&1

