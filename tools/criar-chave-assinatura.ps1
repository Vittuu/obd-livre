# Cria a chave de assinatura DEFINITIVA do APK e grava nos secrets do repositório no GitHub.
#
# Por que: o Android só instala uma versão nova por cima da antiga se as duas forem assinadas pela
# mesma chave. Sem esta chave, o GitHub Actions usa uma chave temporária guardada em cache.
#
# Como usar (PowerShell, na pasta do projeto, com o GitHub CLI logado):
#   powershell -ExecutionPolicy Bypass -File tools\criar-chave-assinatura.ps1
#
# Depois de rodar: a próxima versão do APK sai com a chave nova. Desinstale o OBD Livre UMA vez e
# instale a versão nova (exporte antes as gravações que quiser guardar). Daí em diante, as
# atualizações instalam por cima normalmente.
#
# GUARDE a cópia da chave (pasta mostrada no fim) e a senha num lugar seguro: sem elas não dá para
# publicar atualizações que instalem por cima.

$ErrorActionPreference = 'Stop'

function Find-Keytool {
    $cmd = Get-Command keytool -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    if ($env:JAVA_HOME -and (Test-Path (Join-Path $env:JAVA_HOME 'bin\keytool.exe'))) {
        return (Join-Path $env:JAVA_HOME 'bin\keytool.exe')
    }
    $found = Get-ChildItem 'C:\Program Files\Eclipse Adoptium', 'C:\Program Files\Java', 'C:\Program Files\Microsoft' `
        -Recurse -Filter keytool.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { return $found.FullName }
    throw 'Não encontrei o keytool (vem com o Java). Instale o Java 17 (Adoptium) e tente de novo.'
}

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'Instale o GitHub CLI (gh) e faça login com: gh auth login' }
$repo = (gh repo view --json nameWithOwner --jq .nameWithOwner)
if (-not $repo) { throw 'Rode este script dentro da pasta do repositório obd-livre.' }

$keytool = Find-Keytool
$dir = Join-Path $env:USERPROFILE 'OBD-Livre-chave'
$jks = Join-Path $dir 'obd-livre.jks'
if (Test-Path $jks) { throw "Já existe uma chave em $jks. Use essa (não crie outra, senão as atualizações deixam de instalar)." }
New-Item -ItemType Directory -Force $dir | Out-Null

Write-Host "Repositório: $repo"
$secure = Read-Host 'Escolha uma senha para a chave (mínimo 6 caracteres)' -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
if ($plain.Length -lt 6) { throw 'A senha precisa de pelo menos 6 caracteres.' }

& $keytool -genkeypair -v -keystore $jks -alias obdlivre -keyalg RSA -keysize 4096 -validity 10000 `
    -storepass $plain -keypass $plain -dname 'CN=OBD Livre, O=OBD Livre, C=BR' | Out-Null
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $jks)) { throw 'O keytool não conseguiu criar a chave.' }

$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($jks))
$b64 | gh secret set KEYSTORE_BASE64 --repo $repo
$plain | gh secret set KEYSTORE_PASSWORD --repo $repo
'obdlivre' | gh secret set KEY_ALIAS --repo $repo
$plain | gh secret set KEY_PASSWORD --repo $repo
$plain = $null

Write-Host ''
Write-Host 'Pronto: a chave definitiva foi criada e gravada nos secrets do GitHub.' -ForegroundColor Green
Write-Host "Cópia da chave: $jks"
Write-Host 'Guarde esse arquivo e a senha num lugar seguro (ex.: gerenciador de senhas).'
Write-Host 'Na próxima versão: desinstale o OBD Livre uma vez e instale a nova. Depois disso, as atualizações instalam por cima.'
