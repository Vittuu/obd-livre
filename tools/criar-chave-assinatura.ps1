# Cria a chave de assinatura DEFINITIVA do APK, grava nos secrets do repositório no GitHub e dispara a
# compilação de uma versão nova assinada com ela.
#
# Por que: o Android só instala uma versão nova por cima da antiga se as duas forem assinadas pela
# mesma chave. Sem esta chave, o GitHub Actions compila o APK mas não publica.
#
# Como usar (PowerShell, na pasta do projeto, com o GitHub CLI logado):
#   powershell -ExecutionPolicy Bypass -File tools\criar-chave-assinatura.ps1
#
# Se a chave já existir em %USERPROFILE%\OBD-Livre-chave (por exemplo, numa segunda tentativa), o
# script reaproveita a mesma chave: só pede a senha dela e grava os secrets de novo.
#
# Depois de rodar: quem tem a primeira versão (v0.2.1) instalada precisa desinstalar o OBD Livre UMA
# vez e instalar a nova (exporte antes as gravações que quiser guardar). Daí em diante, as
# atualizações instalam por cima normalmente.
#
# GUARDE a cópia da chave e a senha num lugar seguro: sem elas não dá para publicar atualizações
# que instalem por cima.

# Programs such as keytool and gh write progress to stderr; only their exit codes mean failure here.
$ErrorActionPreference = 'Continue'

$Alias = 'obdlivre'
$PasswordPattern = '^[A-Za-z0-9!@#%&*()_+=.,:;?/-]{6,}$'

function Find-Keytool {
    $cmd = Get-Command keytool -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    if ($env:JAVA_HOME -and (Test-Path (Join-Path $env:JAVA_HOME 'bin\keytool.exe'))) {
        return (Join-Path $env:JAVA_HOME 'bin\keytool.exe')
    }
    $found = Get-ChildItem 'C:\Program Files\Eclipse Adoptium', 'C:\Program Files\Java', 'C:\Program Files\Microsoft', 'C:\Program Files\Android' `
        -Recurse -Filter keytool.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { return $found.FullName }
    return $null
}

function Read-Password([string]$Prompt) {
    $secure = Read-Host $Prompt -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

function Invoke-Keytool([string[]]$Arguments) {
    & $script:Keytool @Arguments *> $null
    return $LASTEXITCODE
}

function Set-RepoSecret([string]$Name, [string]$Value) {
    # The value goes through stdin, never on the command line.
    $Value | gh secret set $Name --repo $script:Repo
    if ($LASTEXITCODE -ne 0) { throw "Não consegui gravar o secret $Name no GitHub (gh secret set)." }
}

try {
    if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
        throw 'Instale o GitHub CLI (gh) e faça login com: gh auth login'
    }
    Push-Location (Split-Path -Parent $PSScriptRoot)
    try { $script:Repo = gh repo view --json nameWithOwner --jq .nameWithOwner }
    finally { Pop-Location }
    if (-not $script:Repo) { throw 'Não consegui identificar o repositório no GitHub. Confira o login com: gh auth status' }

    $script:Keytool = Find-Keytool
    if (-not $script:Keytool) { throw 'Não encontrei o keytool (vem com o Java). Instale o Java 17 (Adoptium) e rode de novo.' }

    $dir = Join-Path $env:USERPROFILE 'OBD-Livre-chave'
    $jks = Join-Path $dir 'obd-livre.jks'
    Write-Host "Repositório: $script:Repo"

    if (Test-Path $jks) {
        Write-Host "Já existe uma chave em $jks. Ela será reaproveitada (criar outra faria as atualizações deixarem de instalar)."
        $plain = Read-Password 'Senha dessa chave'
        if ((Invoke-Keytool @('-list', '-keystore', $jks, '-storepass', $plain, '-alias', $Alias)) -ne 0) {
            throw 'Essa senha não abre a chave (ou o arquivo está danificado). Rode de novo com a senha certa.'
        }
    } else {
        Write-Host 'Escolha uma senha para a chave: no mínimo 6 caracteres, só letras sem acento, números e os símbolos ! @ # % & * ( ) _ + = . , : ; ? / -'
        $plain = Read-Password 'Senha'
        if ($plain -notmatch $PasswordPattern) {
            throw 'Senha fora do padrão: use no mínimo 6 caracteres, só letras sem acento, números e os símbolos indicados.'
        }
        if ((Read-Password 'Repita a senha') -cne $plain) { throw 'As duas senhas não são iguais. Rode de novo.' }
        New-Item -ItemType Directory -Force $dir -ErrorAction Stop | Out-Null
        $code = Invoke-Keytool @('-genkeypair', '-keystore', $jks, '-storetype', 'PKCS12', '-alias', $Alias,
            '-keyalg', 'RSA', '-keysize', '4096', '-validity', '10000',
            '-storepass', $plain, '-keypass', $plain, '-dname', 'CN=OBD Livre, O=OBD Livre, C=BR')
        if ($code -ne 0 -or -not (Test-Path $jks)) { throw 'O keytool não conseguiu criar a chave.' }
        Write-Host "Chave criada em $jks"
    }

    $OutputEncoding = New-Object System.Text.UTF8Encoding $false
    Set-RepoSecret 'KEYSTORE_BASE64' ([Convert]::ToBase64String([IO.File]::ReadAllBytes($jks)))
    Set-RepoSecret 'KEYSTORE_PASSWORD' $plain
    Set-RepoSecret 'KEY_ALIAS' $Alias
    Set-RepoSecret 'KEY_PASSWORD' $plain
    $plain = $null

    Write-Host ''
    Write-Host 'Pronto: a chave definitiva está nos secrets do GitHub.' -ForegroundColor Green
    Write-Host "Cópia da chave: $jks"
    Write-Host 'Guarde esse arquivo e a senha num lugar seguro (ex.: gerenciador de senhas).'

    gh workflow run android.yml --repo $script:Repo --ref main
    if ($LASTEXITCODE -eq 0) {
        Write-Host ''
        Write-Host 'A compilação do APK foi disparada. Em uns 5 minutos a versão nova aparece em:'
        Write-Host "  https://github.com/$script:Repo/releases/latest"
    } else {
        Write-Host 'Não consegui disparar a compilação agora; ela acontece no próximo envio para o GitHub.' -ForegroundColor Yellow
    }
    Write-Host 'Se o celular tem a v0.2.1: desinstale o OBD Livre uma vez e instale a nova. Depois disso, as atualizações instalam por cima.'
} catch {
    Write-Host ''
    Write-Host "Erro: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
