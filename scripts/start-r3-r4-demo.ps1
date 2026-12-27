# One-command local R3/R4 manual testing launcher (fixture datasets only — NOT official competition mode).
param(
  [int]$Port = 3000,
  [switch]$BuildImages
)
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

# 1. Resolve Python 3.10+
$Py312 = Join-Path $env:LocalAppData "Programs\Python\Python312\python.exe"
$Py313 = Join-Path $env:LocalAppData "Programs\Python\Python313\python.exe"
if ($env:RAGTRON_PYTHON) { $Python = $env:RAGTRON_PYTHON }
elseif (Test-Path $Py312) { $Python = $Py312 }
elseif (Test-Path $Py313) { $Python = $Py313 }
else { $Python = "python" }

Write-Host "Using Python: $Python" -ForegroundColor Cyan
$pyVer = & $Python -c "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}.{sys.version_info[2]}')"
Write-Host "Python version: $pyVer"

# 2. Verify Docker Engine
$dockerVer = docker version --format "{{.Server.Version}}"
if ($LASTEXITCODE -ne 0) { throw "Docker Desktop is not running. Start Docker Desktop first." }
Write-Host "Docker Server: $dockerVer" -ForegroundColor Cyan

# 3. Ensure R3 & R4 local grader images exist
$R3Image = "ragtron-r3-grader:fixture"
$R4Image = "ragtron-r4-grader:local"
if ($BuildImages -or -not (docker image inspect $R3Image 2>$null)) {
  Write-Host "Building $R3Image..." -ForegroundColor Yellow
  docker build --pull=false -f ragtron/r3/Dockerfile.grader -t $R3Image .
}
if ($BuildImages -or -not (docker image inspect $R4Image 2>$null)) {
  Write-Host "Building $R4Image..." -ForegroundColor Yellow
  docker build --pull=false -f ragtron/r4/Dockerfile.grader -t $R4Image ragtron/r4
}

# 4. Prepare isolated fixture kits under gitignored data/private/ragtron-demo/
$DemoRoot = Join-Path $RepoRoot "data\private\ragtron-demo"
$R1Dir = Join-Path $DemoRoot "r1"
$R3Dir = Join-Path $DemoRoot "r3"
$R4Dir = Join-Path $DemoRoot "r4"
$R3Artifacts = Join-Path $DemoRoot "r3-artifacts"
$DemoDb = Join-Path $DemoRoot "demo.sqlite"

New-Item -ItemType Directory -Force $R3Artifacts | Out-Null
& $Python -m ragtron.prepare --output $R1Dir
& $Python -m ragtron.prepare --round r3 --output $R3Dir
& $Python -m ragtron.prepare --round r4 --output $R4Dir

# 5. Export isolated demo env vars and start server + workers
$env:PORT = "$Port"
$env:RAGTRON_PYTHON = $Python
$env:COMPETITION_DB_PATH = $DemoDb
$env:RAGTRON_DATA_DIR = $R1Dir
$env:RAGTRON_R3_DATA_DIR = $R3Dir
$env:RAGTRON_R3_ARTIFACT_DIR = $R3Artifacts
$env:RAGTRON_R3_IMAGE = $R3Image
$env:RAGTRON_R4_DATA_DIR = $R4Dir
$env:RAGTRON_R4_IMAGE = $R4Image

Write-Host "`nStarting RAGtron R3/R4 local manual-testing server on http://localhost:$Port" -ForegroundColor Green
Write-Host "In a second terminal, run: node scripts/seed-r3-r4-demo-room.mjs http://localhost:$Port" -ForegroundColor Green
npm run dev
