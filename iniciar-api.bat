@echo off
setlocal EnableExtensions
title OBD Livre API
rem ======================================================================
rem  OBD Livre API - inicia o servidor que junta as viagens do app com os
rem  abastecimentos registrados pelo bot (detalhes em docs\API.md).
rem  Requer o Node.js 22 ou mais novo, disponivel em https://nodejs.org/
rem  Texto sem acentos de proposito: o console do Windows nem sempre usa UTF-8.
rem ======================================================================

rem Para mudar a porta, o endereco ou a pasta dos dados, tire o "rem" do
rem comeco da linha desejada (os valores abaixo sao os padroes):
rem set "PORT=8642"
rem set "HOST=0.0.0.0"
rem set "OBD_API_DATA=server\data"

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
if not exist "server\server.js" goto :sem_servidor

rem --- 2. Confere a versao do Node.js (22 ou mais nova) -----------------
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
if errorlevel 1 goto :node_antigo

rem --- 3. Avisa se o Windows marcou a rede como publica --------------------
rem Numa rede publica o firewall bloqueia o celular (o Node.js costuma ser
rem liberado so em redes privadas).
powershell -NoProfile -Command "if (Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq 'Public' }) { exit 1 }" >nul 2>nul
if errorlevel 1 call :rede_publica

rem --- 4. Roda o servidor nesta janela -----------------------------------
echo.
echo  Iniciando a OBD Livre API...
echo  Na primeira execucao o token de acesso aparece logo abaixo: guarde-o.
echo  Deixe esta janela aberta: fechando, o app e o bot param de alcancar o servidor.
:rodar
node server\server.js
set "CODIGO=%errorlevel%"
rem 1 = o servidor parou de forma inesperada: reinicia sozinho. 0 (Ctrl+C) e
rem 2 (problema ao iniciar, ja explicado acima) param aqui.
if "%CODIGO%"=="1" goto :reiniciar
echo.
echo  O servidor da OBD Livre API foi encerrado.
pause
endlocal & exit /b %CODIGO%

:reiniciar
echo.
echo  O servidor parou de forma inesperada. Reiniciando em 10 segundos...
echo  Para nao reiniciar, feche esta janela.
timeout /t 10 /nobreak >nul
goto :rodar

:rede_publica
echo.
echo  ATENCAO: o Windows marcou a sua rede como PUBLICA.
echo  Numa rede publica o firewall bloqueia o celular: o app nao alcanca o servidor pelo Wi-Fi.
echo  Para corrigir: Configuracoes, Rede e Internet, Wi-Fi, clique na sua rede e escolha
echo  "Rede privada" em "Tipo de perfil de rede".
echo  Com o Tailscale no PC e no celular, o endereco 100.x do PC funciona mesmo assim.
goto :eof

:sem_node
echo.
echo  ====================================================================
echo   O Node.js nao foi encontrado neste computador.
echo  ====================================================================
echo.
echo   A OBD Livre API usa o Node.js 22 ou mais novo.
echo.
echo   1. Baixe e instale a versao LTS em https://nodejs.org/
echo   2. Feche esta janela e abra o iniciar-api.bat de novo.
echo.
pause
endlocal
exit /b 1

:node_antigo
echo.
echo   Esta versao do Node.js e antiga demais para a OBD Livre API:
node --version
echo   Instale a versao LTS, 22 ou mais nova, em https://nodejs.org/
echo.
pause
endlocal
exit /b 1

:sem_servidor
echo.
echo   O arquivo server\server.js nao foi encontrado.
echo   Execute o iniciar-api.bat de dentro da pasta do OBD Livre.
echo.
pause
endlocal
exit /b 1
