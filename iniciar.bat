@echo off
setlocal EnableExtensions
title OBD Livre
rem ======================================================================
rem  OBD Livre - inicia o servidor local e abre o app no navegador.
rem  Requer o Node.js, disponivel em https://nodejs.org/
rem  Para usar outra porta, altere o valor de PORTA logo abaixo.
rem  Texto sem acentos de proposito: o console do Windows nem sempre usa UTF-8.
rem ======================================================================

set "PORTA=8080"
set "ENDERECO=http://localhost:%PORTA%/"

rem Trabalha sempre na pasta deste arquivo, que e a pasta do OBD Livre.
cd /d "%~dp0"

rem --- 1. Verifica se o Node.js esta disponivel --------------------------
where node >nul 2>nul
if not errorlevel 1 goto :node_ok
rem Node instalado mas fora do PATH: tenta as pastas padrao do instalador.
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
if exist "%ProgramFiles%\nodejs\node.exe" goto :node_ok
if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "PATH=%ProgramFiles(x86)%\nodejs;%PATH%"
if exist "%ProgramFiles(x86)%\nodejs\node.exe" goto :node_ok
goto :sem_node

:node_ok
if not exist "tools\serve.mjs" goto :sem_servidor

rem --- 2. Inicia o servidor em outra janela -------------------------------
rem A janela do servidor so fica parada em caso de erro, para a mensagem poder ser lida.
echo.
echo  Iniciando o servidor do OBD Livre em %ENDERECO%
set "PORT=%PORTA%"
start "OBD Livre - servidor" cmd /c "node tools\serve.mjs || pause"

rem --- 3. Espera cerca de 1 segundo para o servidor subir -----------------
ping -n 2 127.0.0.1 >nul 2>nul

rem --- 4. Abre o navegador: Chrome, senao Edge, senao o navegador padrao --
set "NAVEGADOR="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "NAVEGADOR=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined NAVEGADOR if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "NAVEGADOR=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined NAVEGADOR if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "NAVEGADOR=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined NAVEGADOR if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "NAVEGADOR=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined NAVEGADOR if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "NAVEGADOR=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

if not defined NAVEGADOR goto :abrir_padrao
start "" "%NAVEGADOR%" "%ENDERECO%"
goto :fim

:abrir_padrao
start "" "%ENDERECO%"
goto :fim

:sem_node
echo.
echo  ====================================================================
echo   O Node.js nao foi encontrado neste computador.
echo  ====================================================================
echo.
echo   O OBD Livre usa o Node.js para rodar um pequeno servidor local.
echo.
echo   1. Baixe e instale a versao LTS em https://nodejs.org/
echo   2. Feche esta janela e abra o iniciar.bat de novo.
echo.
pause
endlocal
exit /b 1

:sem_servidor
echo.
echo   O arquivo tools\serve.mjs nao foi encontrado.
echo   Execute o iniciar.bat de dentro da pasta do OBD Livre.
echo.
pause
endlocal
exit /b 1

:fim
echo.
echo  OBD Livre aberto em %ENDERECO%
echo  O servidor roda na janela "OBD Livre - servidor". Feche-a para encerrar.
endlocal
exit /b 0
