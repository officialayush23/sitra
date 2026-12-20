# Deletes everything deploy-aws.ps1 created. Asks before deleting.
param([string]$Profile_ = 'blackhaze', [string]$Region = 'ap-south-1', [string]$Name = 'sitra')
$ErrorActionPreference = 'Continue'
function A([string[]]$a) { & aws @a --profile $Profile_ --region $Region 2>&1 | Out-Null }
$Account = (& aws sts get-caller-identity --query Account --output text --profile $Profile_ --region $Region)
$ans = Read-Host "Delete SITRA's Amplify app, Lambda, DynamoDB table (all plan history), IAM role and artifact bucket in $Account/$Region? Type DELETE"
if ($ans -ne 'DELETE') { Write-Host 'Cancelled.'; exit }
$AppId = (& aws amplify list-apps --query "apps[?name=='$Name'].appId | [0]" --output text --profile $Profile_ --region $Region)
if ($AppId -and $AppId -ne 'None') { A @('amplify', 'delete-app', '--app-id', $AppId) }
A @('lambda', 'delete-function-url-config', '--function-name', "$Name-api")
A @('lambda', 'delete-function', '--function-name', "$Name-api")
A @('dynamodb', 'delete-table', '--table-name', "$Name-plans")
A @('iam', 'delete-role-policy', '--role-name', "$Name-lambda-role", '--policy-name', "$Name-app")
A @('iam', 'detach-role-policy', '--role-name', "$Name-lambda-role", '--policy-arn', 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole')
A @('iam', 'delete-role', '--role-name', "$Name-lambda-role")
A @('s3', 'rb', "s3://$Name-artifacts-$Account-$Region", '--force')
Write-Host 'SITRA AWS resources removed.'
