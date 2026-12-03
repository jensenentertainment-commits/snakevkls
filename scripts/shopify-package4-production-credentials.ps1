[CmdletBinding()]
param([ValidateSet('Save','VerifyReadOnly')][string]$Action = 'Save')
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows DPAPI is required.' }
$shop = '245830-2.myshopify.com'
$version = '2026-10'
$directory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'SnakePackage4Production'
$file = Join-Path $directory 'shopify.dpapi.xml'

if ($Action -eq 'Save') {
    if (Test-Path -LiteralPath $file) { throw 'Existing credential file preserved. Arrange rotation separately.' }
    $clientId = Read-Host 'Production app Client ID' -AsSecureString
    $clientSecret = Read-Host 'Production app Client secret' -AsSecureString
    if ($clientId.Length -eq 0 -or $clientSecret.Length -eq 0) { throw 'Both values are required.' }
    New-Item -Path $directory -ItemType Directory -Force | Out-Null
    $tempFile = Join-Path $directory ([guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [pscustomobject]@{ Shop = $shop; ClientId = $clientId; ClientSecret = $clientSecret } |
            Export-Clixml -LiteralPath $tempFile -NoClobber
        [IO.File]::Move($tempFile, $file)
    } finally {
        if (Test-Path -LiteralPath $tempFile) { Remove-Item -LiteralPath $tempFile }
        $clientId.Dispose()
        $clientSecret.Dispose()
    }
    Write-Output 'SNAKE_4_PRODUCTION_DPAPI_SAVED'
    return
}

$stored = Import-Clixml -LiteralPath $file
if ($stored.Shop -ne $shop -or $stored.ClientId -isnot [Security.SecureString] -or
    $stored.ClientSecret -isnot [Security.SecureString]) { throw 'Production credential record is invalid.' }
$exchange = @{
    Uri = "https://$shop/admin/oauth/access_token"
    Method = 'Post'
    ContentType = 'application/x-www-form-urlencoded'
    MaximumRedirection = 0
    TimeoutSec = 20
    Body = @{
        grant_type = 'client_credentials'
        client_id = [Net.NetworkCredential]::new('', $stored.ClientId).Password
        client_secret = [Net.NetworkCredential]::new('', $stored.ClientSecret).Password
    }
}
try { $token = Invoke-RestMethod @exchange -Verbose:$false -Debug:$false }
catch { throw 'Shopify token exchange failed. Check the app installation and organization.' }
finally {
    $exchange.Body.Clear()
    $stored.ClientId.Dispose()
    $stored.ClientSecret.Dispose()
}
try {
    $query = @'
query SnakeProductionReadiness {
  shop { id myshopifyDomain currencyCode }
  currentAppInstallation { accessScopes { handle } }
  files(first:1) { pageInfo { hasNextPage } }
  products(first:1) { nodes { id resourcePublicationsV2(first:1,onlyPublished:false) { pageInfo { hasNextPage } }
    variants(first:1) { nodes { inventoryItem { unitCost { currencyCode } } } } } }
  metafieldDefinitions(first:2,ownerType:PRODUCT,namespace:"$app:snake_4a",key:"registration_id") {
    nodes { type { name } capabilities { uniqueValues { enabled } } } pageInfo { hasNextPage }
  }
}
'@
    $probe = @{
        Uri = "https://$shop/admin/api/$version/graphql.json"
        Method = 'Post'
        ContentType = 'application/json'
        Headers = @{ 'X-Shopify-Access-Token' = $token.access_token }
        Body = @{query = $query} | ConvertTo-Json -Compress
        MaximumRedirection = 0
        TimeoutSec = 25
    }
    $response = Invoke-WebRequest @probe -UseBasicParsing -Verbose:$false -Debug:$false
    $result = $response.Content | ConvertFrom-Json
    if ($result.errors -or $response.Headers['X-Shopify-API-Version'] -ne $version -or
        $result.data.shop.myshopifyDomain -ne $shop -or $result.data.shop.currencyCode -ne 'NOK') {
        throw 'Read probe failed'
    }
    $scopes = @($result.data.currentAppInstallation.accessScopes.handle)
    $definitions = @($result.data.metafieldDefinitions.nodes)
    [pscustomobject]@{
        Shop = $shop
        ShopId = $result.data.shop.id
        Version = $version
        CatalogAccess = ('read_products' -in $scopes -or 'write_products' -in $scopes)
        ProductWriteScope = ('write_products' -in $scopes)
        FilesWriteScope = ('write_files' -in $scopes)
        PublicationReadScope = ('read_publications' -in $scopes -or 'read_channels' -in $scopes)
        FileReadProbe = ($null -ne $result.data.files)
        CostProbeObservedValue = ($null -ne $result.data.products.nodes[0].variants.nodes[0].inventoryItem.unitCost)
        UniqueRegistrationDefinition = ($definitions.Count -eq 1 -and $definitions[0].type.name -eq 'id' -and
            $definitions[0].capabilities.uniqueValues.enabled -eq $true -and -not $result.data.metafieldDefinitions.pageInfo.hasNextPage)
    }
} catch { throw 'Shopify read probe failed. Verify API version, installed scopes, and target shop.' }
finally { $token = $null; $response = $null; $probe = $null }
