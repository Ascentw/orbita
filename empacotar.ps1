# -Beta cria um pacote com cadastro e nome próprios, para usar ao lado do Órbita de uso diário.
param([switch]$Beta)
$ErrorActionPreference = 'Stop'
$previousBeta = $env:ORBITA_BETA
$previousFlags = $env:RUSTFLAGS
Push-Location $PSScriptRoot
try {
    if (-not $previousFlags -and ($HOME -notmatch '\s')) {
        $env:RUSTFLAGS = "--remap-path-prefix=$HOME=/build"
    }
    $env:ORBITA_BETA = if ($Beta) { '1' } else { $null }
    cargo build --release --locked
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao compilar o Órbita.' }
    $metadata = cargo metadata --format-version 1 --locked --offline --filter-platform x86_64-pc-windows-gnu | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0) { throw 'Não foi possível localizar as dependências.' }
    $dependency = $metadata.packages | Where-Object { $_.name -eq 'webview2-com-sys' -and $_.version -eq '0.38.2' } | Select-Object -First 1
    $loader = Join-Path (Split-Path $dependency.manifest_path) 'x64\WebView2Loader.dll'
    $signature = Get-AuthenticodeSignature $loader
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Microsoft Corporation') {
        throw 'Assinatura Microsoft do WebView2Loader.dll não confirmada.'
    }
    $name = if ($Beta) { 'OrbitaBeta' } else { 'Orbita' }
    $out = Join-Path $PSScriptRoot "dist\$name"
    New-Item -ItemType Directory -Path $out -Force | Out-Null
    $exe = Join-Path $metadata.target_directory 'release\orbita.exe'
    $bytes = [IO.File]::ReadAllBytes($exe)
    foreach ($encoding in @([Text.Encoding]::UTF8,[Text.Encoding]::Unicode)) {
        if ($encoding.GetString($bytes).IndexOf($HOME,[StringComparison]::OrdinalIgnoreCase) -ge 0) {
            throw 'Um caminho de perfil foi encontrado no executável. Confira o remapeamento de caminhos do Rust.'
        }
    }
    # Um pacote trocado abriria o cadastro de uso diário.
    $isBeta = [Text.Encoding]::UTF8.GetString($bytes).Contains('OrbitaBeta_v1')
    if ($isBeta -ne [bool]$Beta) { throw 'O executável compilado não é da edição pedida.' }
    Copy-Item $exe (Join-Path $out "$name.exe")
    Copy-Item $loader, 'LEIA-ME.txt' $out
    if ($Beta) { Copy-Item -LiteralPath 'BETA.txt' -Destination $out }
    Copy-Item Licencas $out -Recurse -Force
    Copy-Item Exemplos $out -Recurse -Force
    Write-Output $out
} finally {
    $env:RUSTFLAGS = $previousFlags
    $env:ORBITA_BETA = $previousBeta
    Pop-Location
}
