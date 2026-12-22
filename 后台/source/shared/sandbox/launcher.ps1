param([string]$PayloadFile, [string]$Cwd)
$ErrorActionPreference = 'Stop'
$job = [IntPtr]::Zero
$pi = $null
try {
Add-Type -Namespace XlSbx -Name TokenApi -MemberDefinition @'
[DllImport("advapi32.dll", SetLastError=true)] public static extern bool OpenProcessToken(IntPtr hProcess, uint desiredAccess, out IntPtr hToken);
[DllImport("advapi32.dll", SetLastError=true)] public static extern bool DuplicateTokenEx(IntPtr hExistingToken, uint dwDesiredAccess, IntPtr lpTokenAttributes, int impersonationLevel, int tokenType, out IntPtr phNewToken);
[DllImport("advapi32.dll", SetLastError=true)] public static extern bool CreateRestrictedToken(IntPtr hExistingToken, uint flags, uint disableSidCount, IntPtr sidsToDisable, uint deletePrivilegeCount, IntPtr privilegesToDelete, uint restrictedSidCount, IntPtr sidsToRestrict, out IntPtr phNewToken);
[DllImport("advapi32.dll", SetLastError=true)] public static extern bool SetTokenInformation(IntPtr hToken, int tokenInformationClass, IntPtr tokenInformation, uint tokenInformationLength);
[DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool CreateProcessAsUserW(IntPtr hToken, string lpApplicationName, System.Text.StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
[DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool CreateProcessW(string lpApplicationName, System.Text.StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
[DllImport("kernel32.dll", SetLastError=true)] public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr hObject);
[DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr GetStdHandle(int nStdHandle);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);
[DllImport("kernel32.dll", SetLastError=true)] public static extern uint ResumeThread(IntPtr hThread);
[DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);
[StructLayout(LayoutKind.Sequential)] public struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
  public long PerProcessUserTimeLimit;
  public long PerJobUserTimeLimit;
  public uint LimitFlags;
  public long MinimumWorkingSetSize;
  public long MaximumWorkingSetSize;
  public UIntPtr ActiveProcessLimit;
  public UIntPtr Affinity;
  public uint PriorityClass;
  public uint SchedulingClass;
}
[StructLayout(LayoutKind.Sequential)] public struct IO_COUNTERS {
  public ulong ReadOperationCount;
  public ulong WriteOperationCount;
  public ulong OtherOperationCount;
  public ulong ReadTransferCount;
  public ulong WriteTransferCount;
  public ulong OtherTransferCount;
}
[StructLayout(LayoutKind.Sequential)] public struct JOBOBJECT_BASIC_UI_RESTRICTIONS { public uint UIRestrictionsClass; }
[StructLayout(LayoutKind.Sequential)] public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
  public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
  public IO_COUNTERS IoInfo;
  public long ProcessMemoryLimit;
  public long JobMemoryLimit;
  public long PeakProcessMemoryUsed;
  public long PeakJobMemoryUsed;
}
[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct STARTUPINFO { public uint cb; public string lpReserved; public string lpDesktop; public string lpTitle; public uint dwX; public uint dwY; public uint dwXSize; public uint dwYSize; public uint dwXCountChars; public uint dwYCountChars; public uint dwFillAttribute; public uint dwFlags; public short wShowWindow; public short cbReserved2; public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError; }
[StructLayout(LayoutKind.Sequential)] public struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public uint dwProcessId; public uint dwThreadId; }
public static bool ApplyJobUiRestrictions(IntPtr job, uint flags) {
  JOBOBJECT_BASIC_UI_RESTRICTIONS info = new JOBOBJECT_BASIC_UI_RESTRICTIONS();
  info.UIRestrictionsClass = flags;
  int size = Marshal.SizeOf(typeof(JOBOBJECT_BASIC_UI_RESTRICTIONS));
  IntPtr ptr = Marshal.AllocHGlobal(size);
  try {
    Marshal.StructureToPtr(info, ptr, false);
    return SetInformationJobObject(job, 4, ptr, (uint)size);
  } finally {
    Marshal.FreeHGlobal(ptr);
  }
}
public static int LastJobError = 0;
public static IntPtr CreateLimitedJob(long processMemoryBytes, long jobMemoryBytes, uint maxProcesses) {
  LastJobError = 0;
  IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
  if (job == IntPtr.Zero) { LastJobError = Marshal.GetLastWin32Error(); return IntPtr.Zero; }
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
  // KILL_ON_JOB_CLOSE | PROCESS_MEMORY | JOB_MEMORY | ACTIVE_PROCESS
  info.BasicLimitInformation.LimitFlags = 0x2000 | 0x0100 | 0x0200 | 0x0008;
  info.BasicLimitInformation.ActiveProcessLimit = new UIntPtr(maxProcesses);
  info.ProcessMemoryLimit = processMemoryBytes;
  info.JobMemoryLimit = jobMemoryBytes;
  int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
  IntPtr ptr = Marshal.AllocHGlobal(size);
  try {
    Marshal.StructureToPtr(info, ptr, false);
    if (!SetInformationJobObject(job, 9, ptr, (uint)size)) {
      LastJobError = Marshal.GetLastWin32Error();
      CloseHandle(job);
      return IntPtr.Zero;
    }
    return job;
  } finally {
    Marshal.FreeHGlobal(ptr);
  }
}
'@
$pi = New-Object XlSbx.TokenApi+PROCESS_INFORMATION
$hProc = [System.Diagnostics.Process]::GetCurrentProcess().Handle
$hTok = [IntPtr]::Zero
if (-not [XlSbx.TokenApi]::OpenProcessToken($hProc, 0x0007, [ref]$hTok)) { throw ("OpenProcessToken Win32=" + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
$hNew = [IntPtr]::Zero
if (-not [XlSbx.TokenApi]::DuplicateTokenEx($hTok, 0x001F01FF, [IntPtr]::Zero, 2, 1, [ref]$hNew)) { throw ("DuplicateTokenEx Win32=" + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
# Least-privilege restricted token: DISABLE_MAX_PRIVILEGE (0x1) | LUA_TOKEN (0x4).
# If unavailable, fall back to the duplicated token and keep the MIC layer active.
$hRestricted = [IntPtr]::Zero
if ([XlSbx.TokenApi]::CreateRestrictedToken($hNew, 0x5, 0, [IntPtr]::Zero, 0, [IntPtr]::Zero, 0, [IntPtr]::Zero, [ref]$hRestricted)) {
  [void][XlSbx.TokenApi]::CloseHandle($hNew)
  $hNew = $hRestricted
} else {
  [Console]::Error.WriteLine("[xiaoluo-sandbox] CreateRestrictedToken Win32=" + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error() + "; fallback=duplicated token")
}
$sid = New-Object System.Security.Principal.SecurityIdentifier("S-1-16-4096")
$sidBytes = New-Object byte[] $sid.BinaryLength
$sid.GetBinaryForm($sidBytes, 0)
$sidPtr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($sidBytes.Length)
[System.Runtime.InteropServices.Marshal]::Copy($sidBytes, 0, $sidPtr, $sidBytes.Length)
$tmiPtr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal(16)
$tmi = New-Object byte[] 16
$addr = [int64]$sidPtr
for ($i = 0; $i -lt 8; $i++) { $tmi[$i] = [byte](($addr -shr (8 * $i)) -band 0xFF) }
$tmi[8] = 0x20
[System.Runtime.InteropServices.Marshal]::Copy($tmi, 0, $tmiPtr, 16)
if (-not [XlSbx.TokenApi]::SetTokenInformation($hNew, 25, $tmiPtr, 16)) { throw ("SetTokenInformation Win32=" + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
# Job Object hard limits: 2GB per process, 4GB per job, max 32 active processes, kill tree on close.
$job = [XlSbx.TokenApi]::CreateLimitedJob([long]2147483648, [long]4294967296, [uint32]32)
if ($job -eq [IntPtr]::Zero) { throw ("CreateLimitedJob Win32=" + [XlSbx.TokenApi]::LastJobError) }
# Job UI restrictions: block clipboard read/write, system params, display settings, global atoms,
# and exit-windows (0xBE). HANDLES/DESKTOP bits are left clear so normal GUI child processes still work.
# Non-fatal: if unsupported, keep baseline job limits and report the failure on stderr.
if (-not [XlSbx.TokenApi]::ApplyJobUiRestrictions($job, [uint32]0xBE)) {
  [Console]::Error.WriteLine("[xiaoluo-sandbox] ApplyJobUiRestrictions Win32=" + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error())
}
$si = New-Object XlSbx.TokenApi+STARTUPINFO
$si.cb = [uint32][System.Runtime.InteropServices.Marshal]::SizeOf([type][XlSbx.TokenApi+STARTUPINFO])
$si.dwFlags = 0x100
$si.hStdInput = [XlSbx.TokenApi]::GetStdHandle(-10)
$si.hStdOutput = [XlSbx.TokenApi]::GetStdHandle(-11)
$si.hStdError = [XlSbx.TokenApi]::GetStdHandle(-12)
$psExe = Join-Path ([System.Environment]::SystemDirectory) "WindowsPowerShell\v1.0\powershell.exe"
$cmdLine = [char]34 + $psExe + [char]34 + " -NoProfile -NonInteractive -File " + [char]34 + $PayloadFile + [char]34
$sb = New-Object System.Text.StringBuilder($cmdLine)
# CREATE_NO_WINDOW | CREATE_SUSPENDED: assign to Job before resuming so children cannot race out of limits.
$launched = [XlSbx.TokenApi]::CreateProcessAsUserW($hNew, $psExe, $sb, [IntPtr]::Zero, [IntPtr]::Zero, $true, 0x08000004, [IntPtr]::Zero, $Cwd, [ref]$si, [ref]$pi)
if (-not $launched) {
  $launchErr = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
  # Standard (non-elevated) users lack SeAssignPrimaryTokenPrivilege (error 1314). This launcher process is
  # disposable, so lower our own primary token to Low IL and use plain CreateProcessW; the child inherits Low IL.
  if ($launchErr -eq 1314) {
    $hSelfTok = [IntPtr]::Zero
    # TOKEN_ADJUST_DEFAULT (0x0080) | TOKEN_QUERY (0x0008)
    if (-not [XlSbx.TokenApi]::OpenProcessToken($hProc, 0x0088, [ref]$hSelfTok)) { throw ("OpenProcessToken(self) Win32=" + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
    try {
      if (-not [XlSbx.TokenApi]::SetTokenInformation($hSelfTok, 25, $tmiPtr, 16)) { throw ("SetTokenInformation(self) Win32=" + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
    } finally {
      [void][XlSbx.TokenApi]::CloseHandle($hSelfTok)
    }
    $sbFallback = New-Object System.Text.StringBuilder($cmdLine)
    if (-not [XlSbx.TokenApi]::CreateProcessW($psExe, $sbFallback, [IntPtr]::Zero, [IntPtr]::Zero, $true, 0x08000004, [IntPtr]::Zero, $Cwd, [ref]$si, [ref]$pi)) {
      throw ("CreateProcessW(fallback) Win32=" + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
  } else {
    throw ("CreateProcessAsUser Win32=" + $launchErr)
  }
}
if (-not [XlSbx.TokenApi]::AssignProcessToJobObject($job, $pi.hProcess)) { throw ("AssignProcessToJobObject Win32=" + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
if ([XlSbx.TokenApi]::ResumeThread($pi.hThread) -eq 0xFFFFFFFF) { throw ("ResumeThread Win32=" + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
[void][XlSbx.TokenApi]::WaitForSingleObject($pi.hProcess, [uint32]::MaxValue)
$code = [uint32]0
[void][XlSbx.TokenApi]::GetExitCodeProcess($pi.hProcess, [ref]$code)
exit [int]$code
} catch {
[Console]::Error.WriteLine("[xiaoluo-sandbox] restricted launch failed: " + $_.Exception.Message)
if ($null -ne $pi -and $pi.hProcess -ne [IntPtr]::Zero) { try { [void][XlSbx.TokenApi]::TerminateProcess($pi.hProcess, 740) } catch {} }
exit 740
} finally {
try {
if ($job -ne [IntPtr]::Zero) { [void][XlSbx.TokenApi]::TerminateJobObject($job, 740); [void][XlSbx.TokenApi]::CloseHandle($job) }
if ($null -ne $pi -and $pi.hProcess -ne [IntPtr]::Zero) { [void][XlSbx.TokenApi]::CloseHandle($pi.hProcess) }
if ($null -ne $pi -and $pi.hThread -ne [IntPtr]::Zero) { [void][XlSbx.TokenApi]::CloseHandle($pi.hThread) }
} catch {}
}