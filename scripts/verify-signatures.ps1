#requires -Version 7.2
# Verify the embedded signatures against the WZ release certificate without changing any Windows trust store.
param([Parameter(Mandatory)] [string[]] $Files)
$ErrorActionPreference='Stop'
$certFile=Join-Path $PSScriptRoot '..\assets\wz-clash-signing.cer'
$expected=(Get-FileHash -LiteralPath $certFile -Algorithm SHA256).Hash
function Test-WzImageSignature([string]$file){
  $bytes=[System.IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $file).Path)
  $optional=[BitConverter]::ToUInt32($bytes,60)+24
  $magic=[BitConverter]::ToUInt16($bytes,$optional)
  if ($magic -notin @(267,523)){throw 'Unsupported executable'}
  $directory=$optional+32+$(if($magic -eq 523){112}else{96})
  $start=[BitConverter]::ToUInt32($bytes,$directory)
  $length=[BitConverter]::ToUInt32($bytes,$directory+4)
  if ($start -lt $directory+8 -or $start+$length -ne $bytes.Length -or $length -lt 16){throw "Missing or invalid signature in $file"}
  $size=[BitConverter]::ToUInt32($bytes,$start)
  if ($size -gt $length -or $size -lt 16 -or [BitConverter]::ToUInt16($bytes,$start+6) -ne 2){throw 'Invalid WIN_CERTIFICATE'}
  $cms=[System.Security.Cryptography.Pkcs.SignedCms]::new()
  $cms.Decode([byte[]]$bytes[($start+8)..($start+$size-1)])
  $cms.CheckSignature($true)
  $signer=$cms.SignerInfos[0]
  if ($cms.SignerInfos.Count -ne 1 -or $cms.ContentInfo.ContentType.Value -ne '1.3.6.1.4.1.311.2.1.4' -or $signer.DigestAlgorithm.Value -ne '2.16.840.1.101.3.4.2.1'){throw 'Expected one SHA-256 Authenticode signature'}
  if([Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData($signer.Certificate.RawData)) -ne $expected){throw 'Publisher certificate mismatch'}
  # These release binaries have contiguous PE sections and a trailing certificate table.
  $hash=[System.Security.Cryptography.IncrementalHash]::CreateHash([System.Security.Cryptography.HashAlgorithmName]::SHA256)
  try{
    $hash.AppendData($bytes,0,$optional+64)
    $hash.AppendData($bytes,$optional+68,$directory-$optional-68)
    $hash.AppendData($bytes,$directory+8,$start-$directory-8)
    $digest=[Convert]::ToHexString($hash.GetHashAndReset())
  }finally{$hash.Dispose()}
  if(![Convert]::ToHexString($cms.ContentInfo.Content).EndsWith('300D060960864801650304020105000420'+$digest)){throw "Authenticode digest mismatch in $file"}
  $attr=$signer.UnsignedAttributes | Where-Object {$_.Oid.Value -eq '1.3.6.1.4.1.311.3.3.1'}
  if(!$attr){throw 'Missing RFC 3161 timestamp'}
  $token=$null;$used=0;$tsa=$null
  $timestampBytes=[System.ReadOnlyMemory[byte]]::new($attr.Values[0].RawData)
  if(![System.Security.Cryptography.Pkcs.Rfc3161TimestampToken]::TryDecode($timestampBytes,[ref]$token,[ref]$used)){throw 'Bad timestamp encoding'}
  if(!$token.VerifySignatureForSignerInfo($signer,[ref]$tsa,$null)){throw 'Timestamp signature mismatch'}
  if($token.TokenInfo.Timestamp.LocalDateTime -lt $signer.Certificate.NotBefore -or $token.TokenInfo.Timestamp.LocalDateTime -gt $signer.Certificate.NotAfter){throw 'Timestamp outside certificate validity'}
  $chain=[System.Security.Cryptography.X509Certificates.X509Chain]::new()
  try{
    $chain.ChainPolicy.RevocationMode=[System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
    $chain.ChainPolicy.DisableCertificateDownloads=$true
    $chain.ChainPolicy.ExtraStore.AddRange($token.AsSignedCms().Certificates)
    $chain.ChainPolicy.VerificationTime=$token.TokenInfo.Timestamp.LocalDateTime
    $tsaRoot=$chain.Build($tsa)
  }finally{$chain.Dispose()}
  [pscustomobject]@{file=Split-Path $file -Leaf;sha256=[Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData($bytes));publisher=$signer.Certificate.Subject;publisherSHA256=$expected;matchesPinnedCert=$true;signatureValid=$true;peDigestValid=$true;timestampValid=$true;timestamp=$token.TokenInfo.Timestamp.ToString('o');timestampIssuer=$tsa.Subject;timestampOfflineChain=$tsaRoot;windowsTrust=(Get-AuthenticodeSignature -LiteralPath $file).Status.ToString()}
}
foreach($file in $Files){Test-WzImageSignature $file}
