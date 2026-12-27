param(
  [int]$Port = 3000,
  [switch]$BuildImages
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

function Resolve-Python {
  foreach ($version in @("3.10", "3.12")) {
    if (Get-Command py -ErrorAction SilentlyContinue) {
      try {
        $path = (& py "-$version" -c "import sys; print(sys.executable)").Trim()
        if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $path)) { return $path }
      } catch {}
    }
  }
  if (Get-Command python -ErrorAction SilentlyContinue) {
    $path = (& python -c "import sys; print(sys.executable)").Trim()
    if ($LASTEXITCODE -eq 0) { return $path }
  }
  throw "Python 3.10+ is required. Install it or configure the py launcher."
}

$Python = Resolve-Python
Write-Host "Using Python: $Python" -ForegroundColor Cyan
& $Python -c "import sys; print('Python version:', sys.version.split()[0])"

$DockerVersion = & docker version --format "{{.Server.Version}}"
if ($LASTEXITCODE -ne 0) { throw "Docker Desktop Linux engine is not reachable. Start Docker Desktop, then retry." }
Write-Host "Docker Engine: $DockerVersion" -ForegroundColor Cyan

$Images = @(
  @{ Name = "ragtron-r2-sandbox:smoke"; Args = @("build", "--pull=false", "-f", "ragtron/r2/Dockerfile.sandbox", "-t", "ragtron-r2-sandbox:smoke", ".") },
  @{ Name = "ragtron-r3-grader:fixture"; Args = @("build", "--pull=false", "-f", "ragtron/r3/Dockerfile.grader", "-t", "ragtron-r3-grader:fixture", ".") },
  @{ Name = "ragtron-r4-grader:local"; Args = @("build", "--pull=false", "-f", "ragtron/r4/Dockerfile.grader", "-t", "ragtron-r4-grader:local", "ragtron/r4") }
)
foreach ($Image in $Images) {
  $Present = $false
  & cmd.exe /d /c "docker image inspect $($Image.Name) >NUL 2>&1"
  $Present = $LASTEXITCODE -eq 0
  if ($BuildImages -or -not $Present) {
    Write-Host "Building $($Image.Name)..." -ForegroundColor Yellow
    $DockerArgs = $Image.Args
    & docker @DockerArgs
    if ($LASTEXITCODE -ne 0) { throw "Failed to build $($Image.Name)." }
  }
}

$RunId = Get-Date -Format "yyyyMMdd-HHmmss"
$RunRoot = Join-Path $RepoRoot "data\private\ragtron-full-gameplay\$RunId"
$R1 = Join-Path $RunRoot "r1"
$R3 = Join-Path $RunRoot "r3"
$R4 = Join-Path $RunRoot "r4"
$Artifacts = Join-Path $RunRoot "r3-artifacts"
New-Item -ItemType Directory -Force -Path $Artifacts | Out-Null

& $Python -m ragtron.prepare --output $R1
if ($LASTEXITCODE -ne 0) { throw "R1 fixture preparation failed." }
& $Python -m ragtron.prepare --round r3 --output $R3
if ($LASTEXITCODE -ne 0) { throw "R3 fixture preparation failed." }
& $Python -m ragtron.prepare --round r4 --output $R4
if ($LASTEXITCODE -ne 0) { throw "R4 fixture preparation failed." }

$Rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$SecretBytes = New-Object byte[] 32
$SigningSecretBytes = New-Object byte[] 32
$Rng.GetBytes($SecretBytes)
$Rng.GetBytes($SigningSecretBytes)
$Rng.Dispose()
$env:PORT = "$Port"
$env:RAGTRON_PYTHON = $Python
$env:COMPETITION_DB_PATH = Join-Path $RunRoot "full-gameplay.sqlite"
$env:COMPETITION_SIGNING_SECRET = [Convert]::ToBase64String($SigningSecretBytes)
$env:RAGTRON_DATA_DIR = $R1
$env:RAGTRON_R2_GRADER_MODE = "separated"
$env:RAGTRON_R2_SANDBOX_MODE = "per-check"
$env:RAGTRON_R2_SANDBOX_IMAGE = "ragtron-r2-sandbox:smoke"
$env:RAGTRON_R2_HIDDEN_TESTS_DIR = Join-Path $RepoRoot "tests\fixtures\r2-hidden-tests"
$env:RAGTRON_R2_VARIANT_SECRET = [Convert]::ToBase64String($SecretBytes)
$env:RAGTRON_R3_DATA_DIR = $R3
$env:RAGTRON_R3_ARTIFACT_DIR = $Artifacts
$env:RAGTRON_R3_IMAGE = "ragtron-r3-grader:fixture"
$env:RAGTRON_R4_DATA_DIR = $R4
$env:RAGTRON_R4_IMAGE = "ragtron-r4-grader:local"

Write-Host "`nFixture-only four-round local rehearsal is ready." -ForegroundColor Green
Write-Host "Run data: $RunRoot"
Write-Host "R2 hidden tests: public smoke fixture only; do not use for official scoring."
Write-Host "Open http://localhost:$Port/host.html and create a RAGtron room. Use the round cards to prepare, start, unlock, finish, and publish rounds."
Write-Host "Join at http://localhost:$Port/; use the Team Console for R1/R2 and its R3/R4 workspace link."
Write-Host "Press Ctrl+C to stop the server. Run this script again with -BuildImages to rebuild all graders."
npm run dev
