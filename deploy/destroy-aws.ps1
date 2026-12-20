# Deletes everything deploy-aws.ps1 created. Asks before deleting.
param([string]$Profile_ = 'blackhaze', [string]$Region = 'ap-south-1', [string]$Name = 'sitra')
$ErrorActionPreference = 'Continue'
$env:AWS_PAGER = ''
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + $env:Path
function A([string[]]$a) { & aws @a --profile $Profile_ --region $Region 2>&1 | Out-Null }
$Account = (& aws sts get-caller-identity --query Account --output text --profile $Profile_ --region $Region)
$ans = Read-Host "Delete SITRA's Amplify app, Lambda, Step Functions workflow, EventBridge bus, Cognito user pool (all accounts), DynamoDB table (all events), IAM roles and artifact bucket in $Account/$Region? Type DELETE"
if ($ans -ne 'DELETE') { Write-Host 'Cancelled.'; exit }
$AppId = (& aws amplify list-apps --query "apps[?name=='$Name'].appId | [0]" --output text --profile $Profile_ --region $Region)
if ($AppId -and $AppId -ne 'None') { A @('amplify', 'delete-app', '--app-id', $AppId) }
A @('lambda', 'delete-function-url-config', '--function-name', "$Name-api")
A @('lambda', 'delete-function', '--function-name', "$Name-api")
A @('dynamodb', 'delete-table', '--table-name', "$Name-plans")
A @('iam', 'delete-role-policy', '--role-name', "$Name-lambda-role", '--policy-name', "$Name-app")
A @('iam', 'detach-role-policy', '--role-name', "$Name-lambda-role", '--policy-arn', 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole')
A @('iam', 'delete-role', '--role-name', "$Name-lambda-role")
$Sm = "arn:aws:states:${Region}:${Account}:stateMachine:$Name-plan-approval"
A @('stepfunctions', 'delete-state-machine', '--state-machine-arn', $Sm)
A @('iam', 'delete-role-policy', '--role-name', "$Name-sfn-role", '--policy-name', "$Name-sfn")
A @('iam', 'delete-role', '--role-name', "$Name-sfn-role")
A @('events', 'remove-targets', '--rule', "$Name-all-events", '--event-bus-name', "$Name-bus", '--ids', 'logs')
A @('events', 'delete-rule', '--name', "$Name-all-events", '--event-bus-name', "$Name-bus")
A @('events', 'delete-event-bus', '--name', "$Name-bus")
A @('logs', 'delete-log-group', '--log-group-name', "/aws/events/$Name")
A @('logs', 'delete-resource-policy', '--policy-name', "$Name-events-to-logs")
$Pool = (& aws cognito-idp list-user-pools --max-results 60 --query "UserPools[?Name=='$Name-users'].Id | [0]" --output text --profile $Profile_ --region $Region)
if ($Pool -and $Pool -ne 'None') { A @('cognito-idp', 'delete-user-pool', '--user-pool-id', $Pool) }
A @('s3', 'rb', "s3://$Name-artifacts-$Account-$Region", '--force')
Write-Host 'SITRA AWS resources removed.'
