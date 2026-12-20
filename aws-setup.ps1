# AWS Agent Toolkit setup for Windows (profile: blackhaze, region: ap-south-1)
# Run from PowerShell:
#   powershell -ExecutionPolicy Bypass -File D:\GITHUB\sitra\aws-setup.ps1

$ErrorActionPreference = 'Stop'
$Profile_ = 'blackhaze'
$Region   = 'ap-south-1'

function Step($msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan }
function Refresh-Path {
    $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' +
                [Environment]::GetEnvironmentVariable('Path','User') + ';' +
                "$env:USERPROFILE\.local\bin"
}

# --- Prerequisites ---------------------------------------------------------
Step 'Checking prerequisites (uv, connectivity)'
Refresh-Path
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Write-Host 'uv not found - installing...'
    irm https://astral.sh/uv/install.ps1 | iex
    Refresh-Path
}
uv --version
try {
    Invoke-WebRequest -Uri 'https://awscli.amazonaws.com' -Method Head -UseBasicParsing -TimeoutSec 15 | Out-Null
    Write-Host 'awscli.amazonaws.com reachable'
} catch {
    if ($_.Exception.Response) { Write-Host 'awscli.amazonaws.com reachable' }
    else { throw "Cannot reach https://awscli.amazonaws.com - check your internet connection." }
}

# --- Step 2: AWS CLI -------------------------------------------------------
Step 'Step 2: AWS CLI v2'
if (Get-Command aws -ErrorAction SilentlyContinue) {
    aws --version
} else {
    irm 'https://awscli.amazonaws.com/v2/install.ps1' | iex
    Refresh-Path
    aws --version
}

# --- Step 3: Login (browser) -----------------------------------------------
Step 'Step 3: Sign in to AWS - complete the sign-in in the browser window that opens'
aws configure set region $Region --profile $Profile_
aws login --region $Region --profile $Profile_
if ($LASTEXITCODE -ne 0) { throw 'aws login failed.' }

# --- Step 4: Verify --------------------------------------------------------
Step 'Step 4: Verifying credentials'
aws sts get-caller-identity --profile $Profile_
if ($LASTEXITCODE -ne 0) { throw 'Credential check failed.' }

# --- Step 5: Agent Toolkit wizard -----------------------------------------
Step 'Step 5: Agent Toolkit wizard (answer any prompts)'
aws configure agent-toolkit --yes --region us-east-1 --profile $Profile_
if ($LASTEXITCODE -ne 0) { throw 'Agent Toolkit wizard failed.' }

# --- Step 5b: point aws-mcp entries at the profile -------------------------
Step 'Step 5b: Adding AWS_MCP_PROXY_PROFILES to aws-mcp MCP entries'
$candidates = @(
    "$env:USERPROFILE\.claude.json",
    "$env:USERPROFILE\.cursor\mcp.json",
    "$env:USERPROFILE\.kiro\settings\mcp.json",
    "$env:USERPROFILE\.aws\amazonq\mcp.json",
    "$env:APPDATA\Claude\claude_desktop_config.json",
    "$env:USERPROFILE\.codeium\windsurf\mcp_config.json",
    "D:\GITHUB\sitra\.mcp.json",
    "D:\GITHUB\sitra\.cursor\mcp.json"
)
$script:changed = $false
function Patch-Node($node) {
    if ($null -eq $node) { return }
    if ($node -is [System.Management.Automation.PSCustomObject]) {
        foreach ($p in @($node.PSObject.Properties)) {
            if ($p.Name -eq 'mcpServers' -and $p.Value -and $p.Value.PSObject.Properties['aws-mcp']) {
                $entry = $p.Value.'aws-mcp'
                if (-not $entry.PSObject.Properties['env']) {
                    $entry | Add-Member -NotePropertyName env -NotePropertyValue ([pscustomobject]@{})
                }
                $cur = $entry.env.PSObject.Properties['AWS_MCP_PROXY_PROFILES']
                if ($cur) {
                    if ((" " + $cur.Value + " ") -notlike "* $Profile_ *") {
                        $cur.Value = ($cur.Value + " " + $Profile_).Trim(); $script:changed = $true
                    }
                } else {
                    $entry.env | Add-Member -NotePropertyName AWS_MCP_PROXY_PROFILES -NotePropertyValue $Profile_
                    $script:changed = $true
                }
            }
            Patch-Node $p.Value
        }
    } elseif ($node -is [System.Collections.IEnumerable] -and -not ($node -is [string])) {
        foreach ($i in $node) { Patch-Node $i }
    }
}
$found = 0
foreach ($f in $candidates) {
    if (-not (Test-Path $f)) { continue }
    $raw = Get-Content $f -Raw
    if ($raw -notmatch '"aws-mcp"') { continue }
    $found++
    $script:changed = $false
    $json = $raw | ConvertFrom-Json
    Patch-Node $json
    if ($script:changed) {
        Copy-Item $f "$f.bak-awstoolkit" -Force
        $out = $json | ConvertTo-Json -Depth 100
        [IO.File]::WriteAllText($f, $out, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host "Patched: $f  (backup: $f.bak-awstoolkit)" -ForegroundColor Green
    } else {
        Write-Host "Already set: $f"
    }
}
if ($found -eq 0) {
    Write-Warning 'No aws-mcp entry found in the usual MCP config files. Add this to the aws-mcp entry by hand:  "env": { "AWS_MCP_PROXY_PROFILES": "blackhaze" }'
}
if (Test-Path "$env:USERPROFILE\.codex\config.toml") {
    if ((Get-Content "$env:USERPROFILE\.codex\config.toml" -Raw) -match 'aws-mcp') {
        Write-Warning 'Codex config.toml has aws-mcp: add  env = { AWS_MCP_PROXY_PROFILES = "blackhaze" }  under it by hand.'
    }
}

# --- Step 6: Verify toolkit ------------------------------------------------
Step 'Step 6: Listing available Agent Toolkit skills'
aws agent-toolkit list-available-skills --region us-east-1 --profile $Profile_

Step 'Done'
Write-Host 'Credentials last 12 hours and renew for up to 90 days without signing in again.'
Write-Host 'To add another AWS account later: aws login --profile <name>, add <name> to AWS_MCP_PROXY_PROFILES (space-separated), restart your AI tool.'
Write-Host 'Close your AI tool session and start a new one so it picks up the MCP server, skills and rules.' -ForegroundColor Green
