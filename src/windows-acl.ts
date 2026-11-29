import { spawn } from "node:child_process";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

const command = Buffer.from(`
$ErrorActionPreference = 'Stop'
# PowerShell 7 can pass incompatible module paths through the parent process.
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
$trusted = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')

function Assert-PrivateAcl($acl) {
  $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  if ($null -eq $descriptor.DiscretionaryAcl -or $descriptor.Owner.Value -notin $trusted) { exit 3 }
  foreach ($entry in $descriptor.DiscretionaryAcl) {
    if ($entry -isnot [Security.AccessControl.QualifiedAce]) { exit 3 }
    if ($entry.AceQualifier -eq 'AccessDenied') { continue }
    if ($entry.AceQualifier -ne 'AccessAllowed' -or $entry.SecurityIdentifier.Value -notin $trusted) { exit 3 }
  }
}

switch ($env:BXC_ACL_ACTION) {
  'directory' {
    Assert-PrivateAcl (Get-Acl -LiteralPath $env:BXC_ACL_PATH)
  }
  'read' {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class BoxComputeFileHandle {
  [DllImport("kernel32.dll")]
  private static extern IntPtr GetStdHandle(int standardHandle);
  public static SafeFileHandle Input() {
    return new SafeFileHandle(GetStdHandle(-10), false);
  }
}
'@
    $file = [IO.FileStream]::new([BoxComputeFileHandle]::Input(), [IO.FileAccess]::Read)
    try { Assert-PrivateAcl ($file.GetAccessControl()) }
    finally { $file.Dispose() }
  }
  'write' {
    $acl = [Security.AccessControl.FileSecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in $trusted) {
      $rule = [Security.AccessControl.FileSystemAccessRule]::new(
        [Security.Principal.SecurityIdentifier]::new($sid), 'FullControl', 'Allow')
      $acl.AddAccessRule($rule)
    }
    $rights = [Security.AccessControl.FileSystemRights]'Write, ReadPermissions'
    $file = [IO.FileStream]::new($env:BXC_ACL_PATH, 'CreateNew', $rights, 'None', 4096, 'None', $acl)
    try {
      Assert-PrivateAcl ($file.GetAccessControl())
      [Console]::OpenStandardInput().CopyTo($file)
    } finally { $file.Dispose() }
  }
  default { exit 1 }
}
`, "utf16le").toString("base64");

export class WindowsAclError extends Error {}

type Operation =
  | { kind: "directory" }
  | { kind: "read"; handle: FileHandle }
  | { kind: "write"; contents: string };

export function runWindowsAcl(file: string, operation: Operation): Promise<void> {
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // Pass an open file handle for reads and the contents through a private pipe for writes.
  const input = operation.kind === "read" ? operation.handle.fd : operation.kind === "write" ? "pipe" : "ignore";
  return new Promise((resolve, reject) => {
    const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
      env: { ...process.env, BXC_ACL_PATH: path.toNamespacedPath(file), BXC_ACL_ACTION: operation.kind },
      signal: AbortSignal.timeout(10_000),
      stdio: [input, "ignore", "ignore"],
      windowsHide: true,
    });
    let failed = false;
    const markFailed = () => { failed = true; };
    child.once("error", markFailed);
    child.once("close", (code) => {
      if (code === 0 && !failed) resolve();
      else if (code === 3) reject(new WindowsAclError(`${file} has an unsafe Windows ACL. Limit access to the current user, SYSTEM, and Administrators.`));
      else reject(new WindowsAclError(`Could not enforce the Windows ACL for ${file}`));
    });
    if (operation.kind === "write") {
      child.stdin!.once("error", markFailed);
      child.stdin!.end(operation.contents);
    }
  });
}
