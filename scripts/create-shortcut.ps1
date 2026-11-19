# Creates "Orchard" shortcuts on your Desktop and in the Start menu that open
# Orchard directly (no terminal), plus a keyboard shortcut: Ctrl+Alt+O.
#
#   npm run shortcut
#
# The shortcut runs the last build, so after updating Orchard run `npm run build`
# (or `npm start` once) as usual.

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $root "node_modules\electron\dist\electron.exe"
$icon = Join-Path $root "assets\icon.ico"
$main = Join-Path $root "dist\main\main.js"

if (-not (Test-Path $electron)) { throw "Electron isn't installed. Run 'npm install' (and 'npm run vmp:dev') first." }
if (-not (Test-Path $main)) {
  Write-Host "Building Orchard first..."
  Push-Location $root; npm run build; Pop-Location
}

# Lets us stamp Orchard's AppUserModelID on the shortcuts, so Windows treats
# the shortcut, the running window and a taskbar pin as the same app (one icon).
$aumidCode = @"
using System;
using System.Runtime.InteropServices;
public static class OrchardLnk {
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")] class CShellLink {}
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("0000010b-0000-0000-C000-000000000046")]
  interface IPersistFile {
    void GetClassID(out Guid c);
    [PreserveSig] int IsDirty();
    void Load([MarshalAs(UnmanagedType.LPWStr)] string f, uint mode);
    void Save([MarshalAs(UnmanagedType.LPWStr)] string f, bool remember);
    void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string f);
    void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string f);
  }
  [StructLayout(LayoutKind.Sequential, Pack = 4)] public struct PropertyKey { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Explicit, Size = 24)] public struct PropVariant {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr p;
  }
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
  interface IPropertyStore {
    void GetCount(out uint c);
    void GetAt(uint i, out PropertyKey k);
    void GetValue(ref PropertyKey k, out PropVariant v);
    void SetValue(ref PropertyKey k, ref PropVariant v);
    void Commit();
  }
  public static void SetAppId(string lnk, string appId) {
    var link = new CShellLink();
    ((IPersistFile)link).Load(lnk, 2);
    var key = new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
    var v = new PropVariant { vt = 31, p = Marshal.StringToCoTaskMemUni(appId) };
    var store = (IPropertyStore)link;
    store.SetValue(ref key, ref v);
    store.Commit();
    ((IPersistFile)link).Save(lnk, true);
    Marshal.FreeCoTaskMem(v.p);
  }
}
"@
try { Add-Type -TypeDefinition $aumidCode -Language CSharp } catch { }

$shell = New-Object -ComObject WScript.Shell
$targets = @(
  @{ Path = (Join-Path ([Environment]::GetFolderPath("Desktop")) "Orchard.lnk"); Hotkey = "CTRL+ALT+O" },
  @{ Path = (Join-Path ([Environment]::GetFolderPath("Programs")) "Orchard.lnk"); Hotkey = "" }
)
foreach ($t in $targets) {
  $lnk = $shell.CreateShortcut($t.Path)
  $lnk.TargetPath = $electron
  $lnk.Arguments = "`"$root`""
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = "$icon,0"
  $lnk.Description = "Orchard - Apple Music"
  if ($t.Hotkey) { $lnk.Hotkey = $t.Hotkey }
  $lnk.Save()
  try { [OrchardLnk]::SetAppId($t.Path, "dev.orchard.music") } catch { Write-Host "  (couldn't set the taskbar ID: $($_.Exception.Message))" }
  Write-Host "Created $($t.Path)"
}
Write-Host ""
Write-Host "Done. Double-click 'Orchard' on your desktop, search 'Orchard' in Start, or press Ctrl+Alt+O."
Write-Host "Taskbar: unpin any old Orchard/Electron icon first. Then open Orchard and right-click its taskbar icon > Pin to taskbar"
Write-Host "(or right-click the Start menu entry > Pin to taskbar). Launching will then light up that same icon."
