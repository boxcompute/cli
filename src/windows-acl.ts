import { spawn } from "node:child_process";
import path from "node:path";

const command = Buffer.from(`
$ErrorActionPreference = 'Stop'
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

try {
  switch ($env:BXC_ACL_ACTION) {
    'directory' {
      Assert-PrivateAcl ([IO.Directory]::GetAccessControl($env:BXC_ACL_PATH))
    }
    'read' {
      $file = [IO.FileStream]::new($env:BXC_ACL_PATH, 'Open', 'Read', 'Read')
      try {
        Assert-PrivateAcl ($file.GetAccessControl())
        $file.CopyTo([Console]::OpenStandardOutput())
      } finally { $file.Dispose() }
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
} catch {
  $cause = $_.Exception.GetBaseException()
  if ($env:BXC_ACL_ACTION -eq 'read' -and
      ($cause -is [IO.FileNotFoundException] -or $cause -is [IO.DirectoryNotFoundException])) {
    exit 4
  }
  [Console]::Error.WriteLine($cause.Message)
  exit 1
}
`, "utf16le").toString("base64");

export class WindowsAclError extends Error {
  constructor(message: string, readonly reason: "unsafe" | "unavailable") {
    super(message);
  }
}

type Operation =
  | { kind: "directory" }
  | { kind: "read" }
  | { kind: "write"; contents: string };

export function runWindowsAcl(file: string, operation: { kind: "read" }): Promise<string>;
export function runWindowsAcl(file: string, operation: Exclude<Operation, { kind: "read" }>): Promise<void>;
export function runWindowsAcl(file: string, operation: Operation): Promise<string | void> {
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((resolve, reject) => {
    // Capture file contents in private pipes. Error messages use only stderr.
    const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
      env: { ...process.env, BXC_ACL_PATH: path.toNamespacedPath(file), BXC_ACL_ACTION: operation.kind },
      signal: AbortSignal.timeout(10_000),
      stdio: [operation.kind === "write" ? "pipe" : "ignore", operation.kind === "read" ? "pipe" : "ignore", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let stderr = "";
    let failure: Error | undefined;
    const markFailed = (error: Error) => { failure = error; };
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk.slice(0, 400 - stderr.length); });
    child.once("error", markFailed);
    child.once("close", (code) => {
      if (code === 0 && !failure) return resolve(operation.kind === "read" ? output : undefined);
      if (code === 3) {
        return reject(new WindowsAclError(`${file} has an unsafe Windows ACL. Limit access to the current user, SYSTEM, and Administrators.`, "unsafe"));
      }
      if (code === 4) return reject(new Error(`${file} does not exist`));
      const verb = operation.kind === "write" ? "enforce" : "check";
      const detail = (stderr || failure?.message || "").replace(/\s+/g, " ").trim().slice(0, 400);
      reject(new WindowsAclError(`Could not ${verb} the Windows ACL for ${file}${detail ? ` (${detail})` : ""}`, "unavailable"));
    });
    if (operation.kind === "write") {
      child.stdin!.once("error", markFailed);
      child.stdin!.end(operation.contents);
    }
  });
}
