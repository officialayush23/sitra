# SITRA -> AWS (ap-south-1). Creates or updates:
#   S3 bucket (artifacts) | DynamoDB table (plan history + audit) | IAM role
#   Lambda (FastAPI + OR-Tools, public Function URL) | Amplify Hosting (React app)
#   Cognito (accounts) | EventBridge bus + CloudWatch Logs archive | Step Functions approval workflow
# Prereq: run aws-setup.ps1 first (AWS CLI + `aws login` for profile "blackhaze").
# Run:  powershell -ExecutionPolicy Bypass -File D:\GITHUB\sitra\deploy\deploy-aws.ps1

param(
    [string]$Profile_ = 'blackhaze',
    [string]$Region   = 'ap-south-1',
    [string]$Name     = 'sitra',
    [string]$BedrockModel = 'apac.amazon.nova-lite-v1:0'
)
$ErrorActionPreference = 'Stop'
$env:AWS_PAGER = ''   # never stop at a '-- More --' prompt
$env:PYTHONIOENCODING = 'utf-8'; $env:PYTHONUTF8 = '1'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
# Pick up the AWS CLI even if it was installed after this terminal was opened.
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + $env:Path
foreach ($d in "$env:LOCALAPPDATA\Programs\Amazon\AWSCLIV2", "$env:ProgramFiles\Amazon\AWSCLIV2") {
    if ((Test-Path "$d\aws.exe") -and -not (Get-Command aws -ErrorAction SilentlyContinue)) { $env:Path = "$d;$env:Path" }
}
if (-not (Get-Command aws -ErrorAction SilentlyContinue)) { throw 'AWS CLI not found. Run aws-setup.ps1 first, then open a new terminal.' }
$Here = $PSScriptRoot
$Tmp  = Join-Path $env:TEMP "sitra-deploy"
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null

function Step($m) { Write-Host "`n=== $m ===" -ForegroundColor Cyan }
function Invoke-AwsTry([string[]]$a) {
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $out = & aws @a --profile $Profile_ --region $Region 2>&1
    $code = $LASTEXITCODE; $ErrorActionPreference = $old
    return @{ code = $code; out = ($out | Out-String).Trim() }
}
function Invoke-AwsCli([string[]]$a) {
    $r = Invoke-AwsTry $a
    if ($r.code -ne 0) { throw "aws $($a -join ' ') failed:`n$($r.out)" }
    return $r.out
}
function Write-Json($path, $obj) {
    # -InputObject keeps one-item arrays as arrays (piping would unroll them in Windows PowerShell 5.1)
    [IO.File]::WriteAllText($path, (ConvertTo-Json -InputObject $obj -Depth 20 -Compress), (New-Object Text.UTF8Encoding($false)))
}
function Uri-Path($p) { 'file://' + ($p -replace '\\', '/') }

# The Lambda package ships in parts (each under 25 MB); join them if needed.
$lambdaZip = Join-Path $Here 'sitra-lambda.zip'
$parts = Get-ChildItem -Path $Here -Filter 'sitra-lambda.zip.part*' | Sort-Object Name
if ($parts) {   # always rebuild from the parts so a stale zip is never deployed
    $outStream = [IO.File]::Create($lambdaZip)
    foreach ($p in $parts) { $bytes = [IO.File]::ReadAllBytes($p.FullName); $outStream.Write($bytes, 0, $bytes.Length) }
    $outStream.Close()
    Write-Host "Joined $($parts.Count) parts into sitra-lambda.zip"
}
foreach ($f in 'sitra-lambda.zip', 'frontend-dist.zip') {
    if (-not (Test-Path (Join-Path $Here $f))) { throw "Missing $Here\$f" }
}

Step 'Checking AWS identity'
$Account = Invoke-AwsCli @('sts', 'get-caller-identity', '--query', 'Account', '--output', 'text')
Write-Host "Account $Account, region $Region, profile $Profile_"

# ---------------------------------------------------------------- S3
Step 'S3: artifact bucket'
$Bucket = "$Name-artifacts-$Account-$Region"
if ((Invoke-AwsTry @('s3api', 'head-bucket', '--bucket', $Bucket)).code -ne 0) {
    if ($Region -eq 'us-east-1') { Invoke-AwsCli @('s3api', 'create-bucket', '--bucket', $Bucket) | Out-Null }
    else { Invoke-AwsCli @('s3api', 'create-bucket', '--bucket', $Bucket, '--create-bucket-configuration', "LocationConstraint=$Region") | Out-Null }
    Write-Host "Created $Bucket"
} else { Write-Host "Using $Bucket" }
$Key = "lambda/sitra-lambda-$(Get-Date -Format yyyyMMddHHmmss).zip"
Invoke-AwsCli @('s3', 'cp', (Join-Path $Here 'sitra-lambda.zip'), "s3://$Bucket/$Key") | Out-Null
Write-Host "Uploaded Lambda package to s3://$Bucket/$Key"

# ---------------------------------------------------------------- DynamoDB
Step 'DynamoDB: plan history table'
$Table = "$Name-plans"
if ((Invoke-AwsTry @('dynamodb', 'describe-table', '--table-name', $Table)).code -ne 0) {
    Invoke-AwsCli @('dynamodb', 'create-table', '--table-name', $Table,
        '--attribute-definitions', 'AttributeName=pk,AttributeType=S', 'AttributeName=sk,AttributeType=S',
        '--key-schema', 'AttributeName=pk,KeyType=HASH', 'AttributeName=sk,KeyType=RANGE',
        '--billing-mode', 'PAY_PER_REQUEST') | Out-Null
    Invoke-AwsCli @('dynamodb', 'wait', 'table-exists', '--table-name', $Table) | Out-Null
    Write-Host "Created $Table"
} else { Write-Host "Using $Table" }
$TableArn = Invoke-AwsCli @('dynamodb', 'describe-table', '--table-name', $Table, '--query', 'Table.TableArn', '--output', 'text')

# ---------------------------------------------------------------- Cognito
Step 'Cognito: user accounts'
$PoolName = "$Name-users"
$PoolId = Invoke-AwsCli @('cognito-idp', 'list-user-pools', '--max-results', '60', '--query', "UserPools[?Name=='$PoolName'].Id | [0]", '--output', 'text')
if (-not $PoolId -or $PoolId -eq 'None') {
    $poolCfg = Join-Path $Tmp 'pool.json'
    Write-Json $poolCfg @{
        PoolName = $PoolName; UsernameAttributes = @('email'); AutoVerifiedAttributes = @('email')
        Policies = @{ PasswordPolicy = @{ MinimumLength = 8; RequireUppercase = $true; RequireLowercase = $true; RequireNumbers = $true; RequireSymbols = $false } }
        AccountRecoverySetting = @{ RecoveryMechanisms = @(@{ Name = 'verified_email'; Priority = 1 }) }
        Schema = @(@{ Name = 'name'; AttributeDataType = 'String'; Mutable = $true; Required = $false })
    }
    $PoolId = Invoke-AwsCli @('cognito-idp', 'create-user-pool', '--cli-input-json', (Uri-Path $poolCfg), '--query', 'UserPool.Id', '--output', 'text')
    Write-Host "Created user pool $PoolId"
} else { Write-Host "Using user pool $PoolId" }
$ClientId = Invoke-AwsCli @('cognito-idp', 'list-user-pool-clients', '--user-pool-id', $PoolId, '--query', "UserPoolClients[?ClientName=='$Name-web'].ClientId | [0]", '--output', 'text')
if (-not $ClientId -or $ClientId -eq 'None') {
    $ClientId = Invoke-AwsCli @('cognito-idp', 'create-user-pool-client', '--user-pool-id', $PoolId, '--client-name', "$Name-web", '--no-generate-secret',
        '--explicit-auth-flows', 'ALLOW_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH', '--prevent-user-existence-errors', 'ENABLED',
        '--query', 'UserPoolClient.ClientId', '--output', 'text')
    Write-Host "Created app client $ClientId"
}

# ---------------------------------------------------------------- EventBridge
Step 'EventBridge: domain event bus'
$Bus = "$Name-bus"
if ((Invoke-AwsTry @('events', 'describe-event-bus', '--name', $Bus)).code -ne 0) {
    Invoke-AwsCli @('events', 'create-event-bus', '--name', $Bus) | Out-Null
    Write-Host "Created bus $Bus"
}
$BusArn = "arn:aws:events:${Region}:${Account}:event-bus/$Bus"
$LogGroup = "/aws/events/$Name"
Invoke-AwsTry @('logs', 'create-log-group', '--log-group-name', $LogGroup) | Out-Null
Invoke-AwsTry @('logs', 'put-retention-policy', '--log-group-name', $LogGroup, '--retention-in-days', '30') | Out-Null
$logPolicy = Join-Path $Tmp 'logpolicy.json'
Write-Json $logPolicy @{ Version = '2012-10-17'; Statement = @(@{ Effect = 'Allow'; Principal = @{ Service = @('events.amazonaws.com', 'delivery.logs.amazonaws.com') }
    Action = @('logs:CreateLogStream', 'logs:PutLogEvents'); Resource = "arn:aws:logs:${Region}:${Account}:log-group:/aws/events/*:*" }) }
Invoke-AwsCli @('logs', 'put-resource-policy', '--policy-name', "$Name-events-to-logs", '--policy-document', (Uri-Path $logPolicy)) | Out-Null
Invoke-AwsCli @('events', 'put-rule', '--name', "$Name-all-events", '--event-bus-name', $Bus, '--event-pattern', (Uri-Path (& {
    $f = Join-Path $Tmp 'pattern.json'; Write-Json $f @{ source = @('sitra.events', 'sitra.workflow') }; $f }))) | Out-Null
$targets = Join-Path $Tmp 'targets.json'
Write-Json $targets @(@{ Id = 'logs'; Arn = "arn:aws:logs:${Region}:${Account}:log-group:$LogGroup" })
Invoke-AwsCli @('events', 'put-targets', '--rule', "$Name-all-events", '--event-bus-name', $Bus, '--targets', (Uri-Path $targets)) | Out-Null
Write-Host "Every domain event is archived in CloudWatch Logs: $LogGroup"

$Fn = "$Name-api"
$FnArn = "arn:aws:lambda:${Region}:${Account}:function:$Fn"
$StateMachine = "$Name-plan-approval"
$SmArn = "arn:aws:states:${Region}:${Account}:stateMachine:$StateMachine"

# ---------------------------------------------------------------- IAM
Step 'IAM: Lambda execution role'
$Role = "$Name-lambda-role"
$newRole = $false
if ((Invoke-AwsTry @('iam', 'get-role', '--role-name', $Role)).code -ne 0) {
    $trust = Join-Path $Tmp 'trust.json'
    Write-Json $trust @{ Version = '2012-10-17'; Statement = @(@{ Effect = 'Allow'; Principal = @{ Service = 'lambda.amazonaws.com' }; Action = 'sts:AssumeRole' }) }
    Invoke-AwsCli @('iam', 'create-role', '--role-name', $Role, '--assume-role-policy-document', (Uri-Path $trust)) | Out-Null
    $newRole = $true
    Write-Host "Created $Role"
}
Invoke-AwsCli @('iam', 'attach-role-policy', '--role-name', $Role, '--policy-arn', 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole') | Out-Null
$inline = Join-Path $Tmp 'inline.json'
Write-Json $inline @{ Version = '2012-10-17'; Statement = @(
    @{ Effect = 'Allow'; Action = @('dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:DeleteItem', 'dynamodb:UpdateItem'); Resource = $TableArn },
    @{ Effect = 'Allow'; Action = @('bedrock:InvokeModel', 'bedrock:Converse'); Resource = '*' },
    @{ Effect = 'Allow'; Action = @('events:PutEvents'); Resource = $BusArn },
    @{ Effect = 'Allow'; Action = @('states:StartExecution'); Resource = $SmArn },
    @{ Effect = 'Allow'; Action = @('states:SendTaskSuccess', 'states:SendTaskFailure'); Resource = '*' }
) }
Invoke-AwsCli @('iam', 'put-role-policy', '--role-name', $Role, '--policy-name', "$Name-app", '--policy-document', (Uri-Path $inline)) | Out-Null
$RoleArn = Invoke-AwsCli @('iam', 'get-role', '--role-name', $Role, '--query', 'Role.Arn', '--output', 'text')
if ($newRole) { Write-Host 'Waiting 15 s for the new role to propagate...'; Start-Sleep -Seconds 15 }

# ---------------------------------------------------------------- Lambda
Step 'Lambda: FastAPI + OR-Tools solver'
$envFile = Join-Path $Tmp 'env.json'
$vars = @{ SITRA_TABLE = $Table; SOLVER_WORKERS = '2'; SITRA_USE_BEDROCK = '1'; BEDROCK_MODEL_ID = $BedrockModel
    SITRA_BUS = $Bus; SITRA_STATE_MACHINE = $SmArn; COGNITO_POOL_ID = $PoolId; COGNITO_CLIENT_ID = $ClientId; COGNITO_REGION = $Region }
# Sarvam AI fallback: read backend\.env (gitignored). The key is never printed.
$dotenv = Join-Path (Split-Path $Here -Parent) 'backend\.env'
if (Test-Path $dotenv) {
    foreach ($line in Get-Content $dotenv) {
        if ($line -match '^\s*(SARVAM_API_KEY|SARVAM_MODEL)\s*=\s*(.+?)\s*$') { $vars[$Matches[1]] = $Matches[2].Trim('"', "'") }
    }
}
if ($vars.ContainsKey('SARVAM_API_KEY')) { Write-Host 'Sarvam fallback: key found in backend\.env' } else { Write-Host 'Sarvam fallback: no key in backend\.env (Bedrock + patterns only)' }
Write-Json $envFile @{ Variables = $vars }
if ((Invoke-AwsTry @('lambda', 'get-function', '--function-name', $Fn)).code -ne 0) {
    Invoke-AwsCli @('lambda', 'create-function', '--function-name', $Fn, '--runtime', 'python3.12', '--architectures', 'x86_64',
        '--handler', 'main.handler', '--role', $RoleArn, '--code', "S3Bucket=$Bucket,S3Key=$Key",
        '--timeout', '60', '--memory-size', '3008', '--environment', (Uri-Path $envFile)) | Out-Null
    Write-Host "Created $Fn"
} else {
    Invoke-AwsCli @('lambda', 'update-function-code', '--function-name', $Fn, '--s3-bucket', $Bucket, '--s3-key', $Key) | Out-Null
    Invoke-AwsCli @('lambda', 'wait', 'function-updated-v2', '--function-name', $Fn) | Out-Null
    Invoke-AwsCli @('lambda', 'update-function-configuration', '--function-name', $Fn, '--timeout', '60', '--memory-size', '3008', '--environment', (Uri-Path $envFile)) | Out-Null
    Write-Host "Updated $Fn"
}
Remove-Item $envFile -Force -ErrorAction SilentlyContinue
Invoke-AwsCli @('lambda', 'wait', 'function-active-v2', '--function-name', $Fn) | Out-Null
Invoke-AwsCli @('lambda', 'wait', 'function-updated-v2', '--function-name', $Fn) | Out-Null

if ((Invoke-AwsTry @('lambda', 'get-function-url-config', '--function-name', $Fn)).code -ne 0) {
    Invoke-AwsCli @('lambda', 'create-function-url-config', '--function-name', $Fn, '--auth-type', 'NONE') | Out-Null
}
# Public access to the Function URL (both statements; the second is required on newer accounts)
Invoke-AwsTry @('lambda', 'add-permission', '--function-name', $Fn, '--statement-id', 'PublicUrl', '--action', 'lambda:InvokeFunctionUrl',
    '--principal', '*', '--function-url-auth-type', 'NONE') | Out-Null
Invoke-AwsTry @('lambda', 'add-permission', '--function-name', $Fn, '--statement-id', 'PublicUrlInvoke', '--action', 'lambda:InvokeFunction',
    '--principal', '*', '--invoked-via-function-url') | Out-Null
$ApiUrl = (Invoke-AwsCli @('lambda', 'get-function-url-config', '--function-name', $Fn, '--query', 'FunctionUrl', '--output', 'text')).TrimEnd('/')
Write-Host "API: $ApiUrl"

# ---------------------------------------------------------------- Step Functions
Step 'Step Functions: plan approval workflow'
$SfnRole = "$Name-sfn-role"
$newSfnRole = $false
if ((Invoke-AwsTry @('iam', 'get-role', '--role-name', $SfnRole)).code -ne 0) {
    $sfnTrust = Join-Path $Tmp 'sfn-trust.json'
    Write-Json $sfnTrust @{ Version = '2012-10-17'; Statement = @(@{ Effect = 'Allow'; Principal = @{ Service = 'states.amazonaws.com' }; Action = 'sts:AssumeRole' }) }
    Invoke-AwsCli @('iam', 'create-role', '--role-name', $SfnRole, '--assume-role-policy-document', (Uri-Path $sfnTrust)) | Out-Null
    $newSfnRole = $true
}
$sfnPolicy = Join-Path $Tmp 'sfn-policy.json'
Write-Json $sfnPolicy @{ Version = '2012-10-17'; Statement = @(
    @{ Effect = 'Allow'; Action = @('lambda:InvokeFunction'); Resource = @($FnArn, "${FnArn}:*") },
    @{ Effect = 'Allow'; Action = @('events:PutEvents'); Resource = $BusArn }
) }
Invoke-AwsCli @('iam', 'put-role-policy', '--role-name', $SfnRole, '--policy-name', "$Name-sfn", '--policy-document', (Uri-Path $sfnPolicy)) | Out-Null
$SfnRoleArn = Invoke-AwsCli @('iam', 'get-role', '--role-name', $SfnRole, '--query', 'Role.Arn', '--output', 'text')
if ($newSfnRole) { Write-Host 'Waiting 15 s for the new role to propagate...'; Start-Sleep -Seconds 15 }
$asl = (Get-Content (Join-Path $Here 'statemachine.asl.json') -Raw).Replace('${FunctionArn}', $FnArn).Replace('${BusName}', $Bus)
$aslFile = Join-Path $Tmp 'statemachine.json'
[IO.File]::WriteAllText($aslFile, $asl, (New-Object Text.UTF8Encoding($false)))
if ((Invoke-AwsTry @('stepfunctions', 'describe-state-machine', '--state-machine-arn', $SmArn)).code -ne 0) {
    Invoke-AwsCli @('stepfunctions', 'create-state-machine', '--name', $StateMachine, '--type', 'STANDARD', '--role-arn', $SfnRoleArn, '--definition', (Uri-Path $aslFile)) | Out-Null
    Write-Host "Created state machine $StateMachine"
} else {
    Invoke-AwsCli @('stepfunctions', 'update-state-machine', '--state-machine-arn', $SmArn, '--role-arn', $SfnRoleArn, '--definition', (Uri-Path $aslFile)) | Out-Null
    Write-Host "Updated state machine $StateMachine"
}

Step 'Warming up and checking the API'
try {
    $h = Invoke-RestMethod -Uri "$ApiUrl/api/v1/health" -TimeoutSec 60
    Write-Host ("Health: " + ($h | ConvertTo-Json -Compress)) -ForegroundColor Green
} catch { Write-Warning "Health check failed: $($_.Exception.Message). The app still works in browser mode; check CloudWatch logs for $Fn." }

# ---------------------------------------------------------------- Amplify
Step 'Amplify Hosting: React front end'
$AppId = Invoke-AwsCli @('amplify', 'list-apps', '--query', "apps[?name=='$Name'].appId | [0]", '--output', 'text')
if (-not $AppId -or $AppId -eq 'None') {
    $AppId = Invoke-AwsCli @('amplify', 'create-app', '--name', $Name, '--platform', 'WEB', '--query', 'app.appId', '--output', 'text')
    Write-Host "Created Amplify app $AppId"
}
if ((Invoke-AwsTry @('amplify', 'get-branch', '--app-id', $AppId, '--branch-name', 'main')).code -ne 0) {
    Invoke-AwsCli @('amplify', 'create-branch', '--app-id', $AppId, '--branch-name', 'main', '--stage', 'PRODUCTION') | Out-Null
}

# Add config.json (API URL) into the prebuilt site zip
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$siteZip = Join-Path $Tmp 'site.zip'
Copy-Item (Join-Path $Here 'frontend-dist.zip') $siteZip -Force
$zip = [IO.Compression.ZipFile]::Open($siteZip, 'Update')
$old = $zip.GetEntry('config.json'); if ($old) { $old.Delete() }
$w = New-Object IO.StreamWriter(($zip.CreateEntry('config.json')).Open())
$w.Write((@{ apiUrl = $ApiUrl; region = $Region; cognito = @{ poolId = $PoolId; clientId = $ClientId; region = $Region } } | ConvertTo-Json -Compress -Depth 5)); $w.Close(); $zip.Dispose()

$dep = (Invoke-AwsCli @('amplify', 'create-deployment', '--app-id', $AppId, '--branch-name', 'main', '--output', 'json')) | ConvertFrom-Json
Invoke-WebRequest -Uri $dep.zipUploadUrl -Method Put -InFile $siteZip -ContentType 'application/zip' -UseBasicParsing | Out-Null
Invoke-AwsCli @('amplify', 'start-deployment', '--app-id', $AppId, '--branch-name', 'main', '--job-id', $dep.jobId) | Out-Null
Write-Host 'Deploying site...'
do {
    Start-Sleep -Seconds 5
    $status = Invoke-AwsCli @('amplify', 'get-job', '--app-id', $AppId, '--branch-name', 'main', '--job-id', $dep.jobId, '--query', 'job.summary.status', '--output', 'text')
    Write-Host "  $status"
} while ($status -in @('PENDING', 'PROVISIONING', 'RUNNING'))
if ($status -ne 'SUCCEED') { throw "Amplify deployment ended with $status" }

$Site = "https://main.$AppId.amplifyapp.com"
Step 'Done'
Write-Host "App:  $Site" -ForegroundColor Green
Write-Host "API:  $ApiUrl/api/v1/health" -ForegroundColor Green
Write-Host "Data: DynamoDB table $Table | Lambda $Fn | bucket $Bucket"
Write-Host "Auth: Cognito pool $PoolId | Events: EventBridge bus $Bus (archived to $LogGroup) | Workflow: Step Functions $StateMachine"
Write-Host 'Re-run this script any time to redeploy. Remove everything with destroy-aws.ps1.'
