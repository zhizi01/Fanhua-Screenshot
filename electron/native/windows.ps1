# All protocol text is UTF-8. This helper stays alive so Add-Type runs only once.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public class FanhuaWindow {
  public string id;
  public string title;
  public string className;
  public string processName;
  public int processId;
  public int x;
  public int y;
  public int width;
  public int height;
}

public class FanhuaMonitor {
  public int x;
  public int y;
  public int width;
  public int height;
}

public static class FanhuaNative {
  private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr state);
  private delegate bool MonitorEnumProc(IntPtr monitor, IntPtr hdc, IntPtr rect, IntPtr state);
  [StructLayout(LayoutKind.Sequential)] private struct RECT { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)] private struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc callback, IntPtr state);
  [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
  [StructLayout(LayoutKind.Sequential)] private struct POINT { public int x, y; }
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr state);
  [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
  [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
  [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int count);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr64(IntPtr hwnd, int index);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong32(IntPtr hwnd, int index);
  [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] private static extern int GetFrame(IntPtr hwnd, int attribute, out RECT rect, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] private static extern int GetCloaked(IntPtr hwnd, int attribute, out int value, int size);

  public static void EnableDpi() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { SetProcessDPIAware(); }
  }

  public static bool IsPassiveOverlay(long extendedStyle) {
    const long WS_EX_TRANSPARENT = 0x20;
    const long WS_EX_LAYERED = 0x80000;
    const long WS_EX_NOACTIVATE = 0x08000000;
    const long WS_EX_TOOLWINDOW = 0x80;
    // Click-through, passive utility overlays should not obscure real windows
    // during hit testing. Untitled dialogs, menus and ordinary tool windows stay.
    return (extendedStyle & WS_EX_TRANSPARENT) != 0 &&
      (extendedStyle & (WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)) != 0;
  }

  public static string DisplayTitle(string title, string className) {
    return !String.IsNullOrWhiteSpace(title) ? title :
      (!String.IsNullOrWhiteSpace(className) ? className : "\u672a\u547d\u540d\u7a97\u53e3");
  }

  public static bool NudgeCursor(int dx, int dy) {
    POINT point;
    return GetCursorPos(out point) && SetCursorPos(point.x + dx, point.y + dy);
  }

  // Physical monitor rectangles; this process is per-monitor DPI aware.
  public static FanhuaMonitor[] Monitors() {
    var result = new List<FanhuaMonitor>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr monitor, IntPtr hdc, IntPtr rect, IntPtr state) {
      var info = new MONITORINFO();
      info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
      if (GetMonitorInfo(monitor, ref info)) {
        result.Add(new FanhuaMonitor {
          x = info.rcMonitor.left, y = info.rcMonitor.top,
          width = info.rcMonitor.right - info.rcMonitor.left, height = info.rcMonitor.bottom - info.rcMonitor.top
        });
      }
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }

  private static string ProcessName(uint processId, Dictionary<uint, string> cache) {
    string name;
    if (cache.TryGetValue(processId, out name)) return name;
    name = "";
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
    if (process != IntPtr.Zero) {
      try {
        var path = new StringBuilder(1024);
        int size = path.Capacity;
        if (QueryFullProcessImageName(process, 0, path, ref size)) {
          string full = path.ToString(0, size);
          name = full.Substring(full.LastIndexOf('\\') + 1);
        }
      } finally { CloseHandle(process); }
    }
    cache[processId] = name;
    return name;
  }

  public static FanhuaWindow[] List(int excludedProcessId) {
    var result = new List<FanhuaWindow>();
    var processNames = new Dictionary<uint, string>();
    EnumWindows(delegate(IntPtr hwnd, IntPtr state) {
      if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
      uint processId;
      GetWindowThreadProcessId(hwnd, out processId);
      if (processId == excludedProcessId) return true;
      long extendedStyle = IntPtr.Size == 8 ? GetWindowLongPtr64(hwnd, -20).ToInt64() : GetWindowLong32(hwnd, -20);
      if (IsPassiveOverlay(extendedStyle)) return true;
      int cloaked;
      if (GetCloaked(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      var name = new StringBuilder(256);
      GetClassName(hwnd, name, name.Capacity);
      string className = name.ToString();
      if (className == "Progman" || className == "WorkerW" || className == "Shell_TrayWnd" || className == "Shell_SecondaryTrayWnd") return true;
      var title = new StringBuilder(2048);
      GetWindowText(hwnd, title, title.Capacity);
      RECT rect;
      if (GetFrame(hwnd, 9, out rect, Marshal.SizeOf(typeof(RECT))) != 0 && !GetWindowRect(hwnd, out rect)) return true;
      if (rect.right - rect.left < 2 || rect.bottom - rect.top < 2) return true;
      result.Add(new FanhuaWindow {
        id = hwnd.ToInt64().ToString(), title = DisplayTitle(title.ToString(), className), className = className,
        processName = ProcessName(processId, processNames), processId = (int)processId,
        x = rect.left, y = rect.top, width = rect.right - rect.left, height = rect.bottom - rect.top
      });
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }
}
'@
[FanhuaNative]::EnableDpi()
[Console]::WriteLine('{"ready":true}')

while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $request = $line | ConvertFrom-Json
    switch ($request.command) {
      'windows' { $data = @([FanhuaNative]::List([int]$request.excludeProcessId)) }
      'cursor' { $data = [FanhuaNative]::NudgeCursor([int]$request.dx, [int]$request.dy) }
      'monitors' { $data = @([FanhuaNative]::Monitors()) }
      'fonts' {
        $names = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
        # WPF exposes OpenType/DirectWrite families and localized aliases, unlike
        # the GDI collection alone. Per-user installed fonts are included too.
        try {
          Add-Type -AssemblyName PresentationCore
          $families = @([System.Windows.Media.Fonts]::SystemFontFamilies)
          $userFonts = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Fonts'
          if (Test-Path -LiteralPath $userFonts) {
            $families += @([System.Windows.Media.Fonts]::GetFontFamilies($userFonts + '\'))
          }
          foreach ($family in $families) {
            foreach ($name in $family.FamilyNames.Values) {
              if (![string]::IsNullOrWhiteSpace($name)) { [void]$names.Add($name.Trim()) }
            }
          }
        } catch { # Older systems may not have WPF; retain the GDI enumeration.
        }
        Add-Type -AssemblyName System.Drawing
        $collection = New-Object System.Drawing.Text.InstalledFontCollection
        try {
          foreach ($family in $collection.Families) { [void]$names.Add($family.Name) }
          $data = @($names | Sort-Object)
        }
        finally { $collection.Dispose() }
      }
      default { throw 'Unknown helper command' }
    }
    $response = @{ id = $request.id; data = $data } | ConvertTo-Json -Depth 6 -Compress
    [Console]::WriteLine($response)
  } catch {
    $response = @{ id = $request.id; error = $_.Exception.Message } | ConvertTo-Json -Compress
    [Console]::WriteLine($response)
  }
}
