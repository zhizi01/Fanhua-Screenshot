# All protocol text is UTF-8. This helper stays alive so Add-Type runs only once.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Threading;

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

public class FanhuaForeground {
  public string id;
  public string className;
  public string processPath;
  public int x;
  public int y;
  public int width;
  public int height;
  public bool fullscreen;
  public bool exclusive;
  public bool cursorHidden;
  public bool cursorClipped;
}

// Some games suppress WM_HOTKEY for the whole system while focused. Raw Input
// still reaches a background window without hooks or touching the game process.
// Only a match of the configured combination is reported; no key is stored.
public static class FanhuaHotkey {
  [StructLayout(LayoutKind.Sequential)] private struct RAWINPUTDEVICE { public ushort usagePage, usage; public uint flags; public IntPtr target; }
  [StructLayout(LayoutKind.Sequential)] private struct RAWINPUTHEADER { public uint type, size; public IntPtr device, wParam; }
  [StructLayout(LayoutKind.Sequential)] private struct RAWKEYBOARD { public ushort makeCode, flags, reserved, key; public uint message, extra; }
  [StructLayout(LayoutKind.Sequential)] private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public int x, y; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr CreateWindowEx(uint extendedStyle, string className, string title, uint style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr state);
  [DllImport("user32.dll", SetLastError = true)] private static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] devices, uint count, uint size);
  [DllImport("user32.dll")] private static extern uint GetRawInputData(IntPtr input, uint command, IntPtr data, ref uint size, uint headerSize);
  [DllImport("user32.dll")] private static extern int GetMessage(out MSG message, IntPtr hwnd, uint min, uint max);
  [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref MSG message);
  [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);

  private static volatile int watchedKey;
  private static volatile int watchedModifiers;
  private static volatile string failure;
  private static Thread thread;

  // Modifier bits match RegisterHotKey: Alt 1, Ctrl 2, Shift 4, Win 8.
  public static bool Watch(int key, int modifiers) {
    watchedKey = 0;
    watchedModifiers = modifiers;
    watchedKey = key;
    if (key != 0 && thread == null) {
      var started = new ManualResetEvent(false);
      failure = null;
      thread = new Thread(delegate() { Listen(started); });
      thread.IsBackground = true;
      thread.Priority = ThreadPriority.AboveNormal;
      thread.Start();
      started.WaitOne(2000);
      if (failure != null) { thread = null; throw new InvalidOperationException(failure); }
    }
    return key != 0;
  }

  private static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }

  private static int Modifiers() {
    return (Down(0x12) ? 1 : 0) | (Down(0x11) ? 2 : 0) | (Down(0x10) ? 4 : 0) | (Down(0x5B) || Down(0x5C) ? 8 : 0);
  }

  private static void Listen(ManualResetEvent started) {
    IntPtr hwnd = CreateWindowEx(0, "STATIC", "", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    const uint RIDEV_INPUTSINK = 0x100;
    var devices = new RAWINPUTDEVICE[] { new RAWINPUTDEVICE { usagePage = 1, usage = 6, flags = RIDEV_INPUTSINK, target = hwnd } };
    if (hwnd == IntPtr.Zero || !RegisterRawInputDevices(devices, 1, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)))) {
      failure = "Raw input is unavailable: " + Marshal.GetLastWin32Error();
      started.Set();
      return;
    }
    started.Set();
    uint headerSize = (uint)Marshal.SizeOf(typeof(RAWINPUTHEADER));
    uint capacity = headerSize + 64;
    IntPtr buffer = Marshal.AllocHGlobal((int)capacity);
    int heldKey = 0;
    MSG message;
    while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) {
      if (message.message == 0xFF) {
        uint size = capacity;
        uint read = GetRawInputData(message.lParam, 0x10000003, buffer, ref size, headerSize);
        if (read != UInt32.MaxValue && read > headerSize && Marshal.ReadInt32(buffer) == 1) {
          var keyboard = (RAWKEYBOARD)Marshal.PtrToStructure(new IntPtr(buffer.ToInt64() + headerSize), typeof(RAWKEYBOARD));
          bool released = (keyboard.flags & 1) != 0;
          if (released) { if (keyboard.key == heldKey) heldKey = 0; }
          else if (keyboard.key != 0 && keyboard.key == watchedKey && keyboard.key != heldKey) {
            heldKey = keyboard.key;
            if (Modifiers() == watchedModifiers) Console.WriteLine("{\"event\":\"hotkey\"}");
          }
        }
      }
      DispatchMessage(ref message);
    }
    Marshal.FreeHGlobal(buffer);
  }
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

  [StructLayout(LayoutKind.Sequential)] private struct CURSORINFO { public int cbSize; public int flags; public IntPtr cursor; public POINT position; }
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hwnd, int command);
  [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool IsHungAppWindow(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] private static extern bool GetCursorInfo(ref CURSORINFO info);
  [DllImport("user32.dll")] private static extern bool GetClipCursor(out RECT rect);
  [DllImport("user32.dll")] private static extern bool ClipCursor(IntPtr rect);
  [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
  [DllImport("shell32.dll")] private static extern int SHQueryUserNotificationState(out int state);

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

  private static string ProcessPath(uint processId) {
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
    if (process != IntPtr.Zero) {
      try {
        var path = new StringBuilder(1024);
        int size = path.Capacity;
        if (QueryFullProcessImageName(process, 0, path, ref size)) return path.ToString(0, size);
      } finally { CloseHandle(process); }
    }
    return "";
  }

  private static string ProcessName(uint processId, Dictionary<uint, string> cache) {
    string name;
    if (cache.TryGetValue(processId, out name)) return name;
    string full = ProcessPath(processId);
    name = full.Substring(full.LastIndexOf('\\') + 1);
    cache[processId] = name;
    return name;
  }

  private static bool IsShellClass(string className) {
    return className == "Progman" || className == "WorkerW" || className == "Shell_TrayWnd" || className == "Shell_SecondaryTrayWnd";
  }

  private static long WindowLong(IntPtr hwnd, int index) {
    return IntPtr.Size == 8 ? GetWindowLongPtr64(hwnd, index).ToInt64() : GetWindowLong32(hwnd, index);
  }

  // Reads window metadata only: the target process is never opened for memory access.
  public static FanhuaForeground Foreground(int excludedProcessId) {
    IntPtr hwnd = GetForegroundWindow();
    if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd) || IsIconic(hwnd)) return null;
    uint processId;
    GetWindowThreadProcessId(hwnd, out processId);
    if (processId == excludedProcessId) return null;
    var name = new StringBuilder(256);
    GetClassName(hwnd, name, name.Capacity);
    if (IsShellClass(name.ToString())) return null;
    RECT rect;
    if (GetFrame(hwnd, 9, out rect, Marshal.SizeOf(typeof(RECT))) != 0 && !GetWindowRect(hwnd, out rect)) return null;
    if (rect.right - rect.left < 2 || rect.bottom - rect.top < 2) return null;
    var monitor = new MONITORINFO();
    monitor.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    bool covers = GetMonitorInfo(MonitorFromWindow(hwnd, 2), ref monitor) &&
      rect.left <= monitor.rcMonitor.left && rect.top <= monitor.rcMonitor.top &&
      rect.right >= monitor.rcMonitor.right && rect.bottom >= monitor.rcMonitor.bottom;
    // A maximized desktop window also covers the monitor with an auto-hidden taskbar.
    const long WS_CAPTION = 0xC00000;
    bool caption = (WindowLong(hwnd, -16) & WS_CAPTION) == WS_CAPTION;
    int notification;
    bool exclusive = covers && SHQueryUserNotificationState(out notification) == 0 && notification == 3;
    var cursor = new CURSORINFO();
    cursor.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
    RECT clip;
    bool clipped = GetClipCursor(out clip) &&
      (clip.right - clip.left < GetSystemMetrics(78) || clip.bottom - clip.top < GetSystemMetrics(79));
    return new FanhuaForeground {
      id = hwnd.ToInt64().ToString(), className = name.ToString(), processPath = ProcessPath(processId),
      x = rect.left, y = rect.top, width = rect.right - rect.left, height = rect.bottom - rect.top,
      fullscreen = covers && !caption, exclusive = exclusive,
      cursorHidden = GetCursorInfo(ref cursor) && (cursor.flags & 1) == 0, cursorClipped = clipped
    };
  }

  [StructLayout(LayoutKind.Sequential)] private struct BITMAPINFO { public int size, width, height; public short planes, bits; public int compression, imageSize, xPerMeter, yPerMeter, used, important, colors; }
  [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
  [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
  [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFO info, uint usage, out IntPtr bits, IntPtr section, uint offset);
  [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr item);
  [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr item);
  [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr target, int x, int y, int width, int height, IntPtr source, int sourceX, int sourceY, uint operation);

  // Deflated BGRA pixels of one screen area, either from the composed screen or
  // from the window's own DWM surface. Avoids capturing every open window.
  public static string Picture(long handle, int x, int y, int width, int height, bool print) {
    var hwnd = new IntPtr(handle);
    RECT rect;
    if (width < 1 || height < 1 || (long)width * height > 100000000 || !IsWindow(hwnd) || !GetWindowRect(hwnd, out rect)) return null;
    if (print) {
      if (IsHungAppWindow(hwnd)) return null;
      // The printed surface starts at the window rectangle, including its hidden border.
      if (x < rect.left || y < rect.top || x + width > rect.right || y + height > rect.bottom) return null;
    }
    int fullWidth = print ? rect.right - rect.left : width;
    int fullHeight = print ? rect.bottom - rect.top : height;
    IntPtr screen = GetDC(IntPtr.Zero), memory = CreateCompatibleDC(screen), bitmap = IntPtr.Zero, previous = IntPtr.Zero;
    try {
      var info = new BITMAPINFO { size = 40, width = fullWidth, height = -fullHeight, planes = 1, bits = 32 };
      IntPtr bits;
      bitmap = CreateDIBSection(screen, ref info, 0, out bits, IntPtr.Zero, 0);
      if (bitmap == IntPtr.Zero) return null;
      previous = SelectObject(memory, bitmap);
      const uint PW_RENDERFULLCONTENT = 2, SRCCOPY = 0xCC0020;
      if (!(print ? PrintWindow(hwnd, memory, PW_RENDERFULLCONTENT) : BitBlt(memory, 0, 0, width, height, screen, x, y, SRCCOPY))) return null;
      int left = print ? x - rect.left : 0, top = print ? y - rect.top : 0;
      var row = new byte[width * 4];
      using (var output = new MemoryStream()) {
        using (var deflate = new DeflateStream(output, CompressionLevel.Fastest, true)) {
          for (int line = 0; line < height; line++) {
            Marshal.Copy(new IntPtr(bits.ToInt64() + ((long)(top + line) * fullWidth + left) * 4), row, 0, row.Length);
            deflate.Write(row, 0, row.Length);
          }
        }
        return Convert.ToBase64String(output.GetBuffer(), 0, (int)output.Length);
      }
    } finally {
      if (previous != IntPtr.Zero) SelectObject(memory, previous);
      if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
      DeleteDC(memory);
      ReleaseDC(IntPtr.Zero, screen);
    }
  }

  // Focus the overlay over a game (releasing its mouse lock), or return to the game.
  public static bool Activate(long handle, bool restore) {
    var hwnd = new IntPtr(handle);
    if (!IsWindow(hwnd)) return false;
    if (restore) { if (IsIconic(hwnd)) ShowWindowAsync(hwnd, 9); }
    else {
      if (!IsWindowVisible(hwnd)) return false;
      ClipCursor(IntPtr.Zero);
    }
    IntPtr foreground = GetForegroundWindow();
    if (foreground == hwnd) return true;
    if (SetForegroundWindow(hwnd) && GetForegroundWindow() == hwnd) return true;
    if (foreground == IntPtr.Zero || IsHungAppWindow(foreground) || IsHungAppWindow(hwnd)) return false;
    uint ignored;
    uint owner = GetWindowThreadProcessId(foreground, out ignored);
    uint current = GetCurrentThreadId();
    if (!AttachThreadInput(current, owner, true)) return false;
    try { SetForegroundWindow(hwnd); } finally { AttachThreadInput(current, owner, false); }
    return GetForegroundWindow() == hwnd;
  }

  public static FanhuaWindow[] List(int excludedProcessId) {
    var result = new List<FanhuaWindow>();
    var processNames = new Dictionary<uint, string>();
    EnumWindows(delegate(IntPtr hwnd, IntPtr state) {
      if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
      uint processId;
      GetWindowThreadProcessId(hwnd, out processId);
      if (processId == excludedProcessId) return true;
      long extendedStyle = WindowLong(hwnd, -20);
      if (IsPassiveOverlay(extendedStyle)) return true;
      int cloaked;
      if (GetCloaked(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      var name = new StringBuilder(256);
      GetClassName(hwnd, name, name.Capacity);
      string className = name.ToString();
      if (IsShellClass(className)) return true;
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
      'foreground' { $data = [FanhuaNative]::Foreground([int]$request.excludeProcessId) }
      'activate' { $data = [FanhuaNative]::Activate([long]$request.handle, [bool]$request.restore) }
      'picture' {
        # Base64 needs no escaping; ConvertTo-Json is slow with strings this large.
        $picture = [FanhuaNative]::Picture([long]$request.handle, [int]$request.x, [int]$request.y, [int]$request.width, [int]$request.height, [bool]$request.print)
        [Console]::WriteLine('{"id":' + [int]$request.id + ',"data":"' + $picture + '"}')
        continue
      }
      'hotkey' { $data = [FanhuaHotkey]::Watch([int]$request.key, [int]$request.modifiers) }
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
