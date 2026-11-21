param(
  [switch]$ReleaseOnly
)

$ErrorActionPreference = 'Stop'

if (-not ([System.Management.Automation.PSTypeName]'EchoFlowWin.Native').Type) {
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

namespace EchoFlowWin {
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public InputUnion u;
  }

  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public int mouseData;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct HARDWAREINPUT {
    public uint uMsg;
    public ushort wParamL;
    public ushort wParamH;
  }

  public static class Native {
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    // Built in C#: PowerShell assigns nested struct fields on a copy, which silently sends empty INPUTs.
    public static INPUT Mouse(uint flags, int data) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; return i; }
    public static INPUT MouseMove(int dx, int dy) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.dwFlags = 0x0001; return i; }
    public static INPUT Key(ushort vk, ushort scan, uint flags) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  }
}
"@
}

function New-MouseInput([uint32]$flags, [int]$mouseData = 0) {
  return [EchoFlowWin.Native]::Mouse($flags, $mouseData)
}

function New-MouseMoveInput([int]$dx, [int]$dy) {
  return [EchoFlowWin.Native]::MouseMove($dx, $dy)
}

function New-KeyInput([uint16]$vk, [uint16]$scan, [uint32]$flags) {
  return [EchoFlowWin.Native]::Key($vk, $scan, $flags)
}

function Invoke-SendInput([uint32]$count, [EchoFlowWin.INPUT[]]$inputs, [int]$size) {
  return [EchoFlowWin.Native]::SendInput($count, $inputs, $size)
}

function Invoke-SetCursorPos([int]$x, [int]$y) {
  return [EchoFlowWin.Native]::SetCursorPos($x, $y)
}

function Invoke-Sleep([int]$ms) {
  Start-Sleep -Milliseconds $ms
}

function Send-Inputs([EchoFlowWin.INPUT[]]$inputs, [bool]$ignoreFailure = $false) {
  $size = [System.Runtime.InteropServices.Marshal]::SizeOf([type][EchoFlowWin.INPUT])
  $sent = Invoke-SendInput ([uint32]$inputs.Length) $inputs $size
  if (-not $ignoreFailure -and $sent -ne $inputs.Length) {
    $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
    throw "SendInput sent $sent of $($inputs.Length) events (Win32 error $err)"
  }
}

$script:heldButtons = New-Object System.Collections.Generic.HashSet[string]
$script:heldKeys = New-Object System.Collections.Generic.List[uint16]

function Release-TrackedInputs {
  $inputs = New-Object System.Collections.Generic.List[EchoFlowWin.INPUT]
  for ($i = $script:heldKeys.Count - 1; $i -ge 0; $i--) {
    $inputs.Add((New-KeyInput $script:heldKeys[$i] 0 0x0002))
  }
  foreach ($btn in $script:heldButtons) {
    $upFlag = switch ($btn) {
      'left' { [uint32]0x0004 }
      'right' { [uint32]0x0010 }
      'middle' { [uint32]0x0040 }
      default { [uint32]0 }
    }
    if ($upFlag -ne 0) {
      $inputs.Add((New-MouseInput $upFlag))
    }
  }
  $script:heldKeys.Clear()
  $script:heldButtons.Clear()
  if ($inputs.Count -gt 0) {
    Send-Inputs ([EchoFlowWin.INPUT[]]$inputs.ToArray()) $true
  }
}

function Resolve-VirtualKey([string]$key) {
  $map = @{
    enter = 0x0D; tab = 0x09; escape = 0x1B; backspace = 0x08; delete = 0x2E
    left = 0x25; up = 0x26; right = 0x27; down = 0x28; home = 0x24; end = 0x23
    control = 0x11; shift = 0x10; alt = 0x12; space = 0x20; ' ' = 0x20
  }
  $lower = $key.ToLowerInvariant()
  if ($map.ContainsKey($lower)) { return [uint16]$map[$lower] }
  if ($key.Length -eq 1) {
    $upper = $key.ToUpperInvariant()
    $code = [int][char]$upper
    if (($code -ge 48 -and $code -le 57) -or ($code -ge 65 -and $code -le 90)) {
      return [uint16]$code
    }
  }
  throw "Unsupported key: $key"
}

function Release-HeldInputs {
  $list = New-Object System.Collections.Generic.List[EchoFlowWin.INPUT]
  foreach ($item in @(
    (New-KeyInput 0x11 0 0x0002), # VK_CONTROL
    (New-KeyInput 0xA2 0 0x0002), # VK_LCONTROL
    (New-KeyInput 0xA3 0 0x0003), # VK_RCONTROL (extended)
    (New-KeyInput 0x10 0 0x0002), # VK_SHIFT
    (New-KeyInput 0xA0 0 0x0002), # VK_LSHIFT
    (New-KeyInput 0xA1 0 0x0002), # VK_RSHIFT
    (New-KeyInput 0x12 0 0x0002), # VK_MENU (Alt)
    (New-KeyInput 0xA4 0 0x0002), # VK_LMENU
    (New-KeyInput 0xA5 0 0x0003), # VK_RMENU (extended)
    (New-MouseInput 0x0004),      # MOUSEEVENTF_LEFTUP
    (New-MouseInput 0x0010)       # MOUSEEVENTF_RIGHTUP
  )) {
    $list.Add($item)
  }
  if (-not [string]::IsNullOrWhiteSpace($env:ECHOFLOW_HELD_KEYS)) {
    try {
      foreach ($k in ($env:ECHOFLOW_HELD_KEYS | ConvertFrom-Json)) {
        try {
          $vk = Resolve-VirtualKey ([string]$k)
          $list.Add((New-KeyInput $vk 0 0x0002))
        } catch {}
      }
    } catch {}
  }
  if (-not [string]::IsNullOrWhiteSpace($env:ECHOFLOW_HELD_BUTTONS)) {
    try {
      foreach ($btn in ($env:ECHOFLOW_HELD_BUTTONS | ConvertFrom-Json)) {
        $upFlag = switch ([string]$btn) {
          'left' { [uint32]0x0004 }
          'right' { [uint32]0x0010 }
          'middle' { [uint32]0x0040 }
          default { [uint32]0 }
        }
        if ($upFlag -ne 0) { $list.Add((New-MouseInput $upFlag)) }
      }
    } catch {}
  }
  Send-Inputs ([EchoFlowWin.INPUT[]]$list.ToArray()) $true
}

if ($ReleaseOnly -or $env:ECHOFLOW_RELEASE_ONLY -eq '1') {
  Release-HeldInputs
  exit 0
}

[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$script:dpiAwareness = 'unaware'
if ($env:ECHOFLOW_WIN32_LIB_ONLY -ne '1') {
  try {
    if ([EchoFlowWin.Native]::SetProcessDpiAwarenessContext([IntPtr]::new(-4))) {
      $script:dpiAwareness = 'per-monitor-v2'
    } elseif ([EchoFlowWin.Native]::SetProcessDPIAware()) {
      $script:dpiAwareness = 'system'
    }
  } catch {
    if ([EchoFlowWin.Native]::SetProcessDPIAware()) {
      $script:dpiAwareness = 'system'
    }
  }
}

if ($env:ECHOFLOW_WIN32_LIB_ONLY -ne '1') {
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase

$uiaRefs = @(
  [System.Windows.Automation.AutomationElement].Assembly.Location,
  [System.Windows.Automation.ControlType].Assembly.Location,
  [System.Windows.Rect].Assembly.Location
)

if (-not ([System.Management.Automation.PSTypeName]'EchoFlowWin.UiaHelper').Type) {
Add-Type -ReferencedAssemblies $uiaRefs -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Automation;

namespace EchoFlowWin {
  public class UiBox {
    public int x;
    public int y;
    public int width;
    public int height;
  }

  public class UiPoint {
    public int x;
    public int y;
  }

  public class UiElementInfo {
    public int id;
    public string name;
    public string controlType;
    public string automationId;
    public UiBox bounds;
    public UiPoint center;
  }

  public class UiaResult {
    public string windowTitle;
    public UiElementInfo[] elements;
  }

  public static class UiaHelper {
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT {
      public int Left;
      public int Top;
      public int Right;
      public int Bottom;
    }

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    private static readonly HashSet<string> SkippedContainers = new HashSet<string>(StringComparer.Ordinal) {
      "Window", "Pane", "ToolBar", "Group", "Tab", "TitleBar", "MenuBar", "Header", "StatusBar", "ScrollBar", "Separator", "Thumb"
    };

    private static readonly HashSet<string> InteractiveTypes = new HashSet<string>(StringComparer.Ordinal) {
      "Button", "Edit", "CheckBox", "ComboBox", "Hyperlink", "ListItem", "MenuItem",
      "RadioButton", "TabItem", "TreeItem", "Slider", "Spinner", "SplitButton", "DataItem", "Document"
    };

    private static string Truncate(string value, int maxLen) {
      if (string.IsNullOrEmpty(value)) return "";
      string clean = value.Replace("\r", " ").Replace("\n", " ").Trim();
      return clean.Length > maxLen ? clean.Substring(0, maxLen) : clean;
    }

    private static AutomationElement FindTargetWindow(string titleSubstring, int monLeft, int monTop, int monWidth, int monHeight) {
      if (string.IsNullOrEmpty(titleSubstring)) {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) throw new Exception("No foreground window found");
        AutomationElement fgEl = AutomationElement.FromHandle(fg);
        if (fgEl == null) throw new Exception("Foreground window is unavailable to UI Automation");
        return fgEl;
      }

      IntPtr best = IntPtr.Zero;
      IntPtr fallback = IntPtr.Zero;
      EnumWindows((hWnd, lParam) => {
        if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;
        int len = GetWindowTextLength(hWnd);
        if (len <= 0) return true;
        StringBuilder sb = new StringBuilder(len + 1);
        GetWindowText(hWnd, sb, sb.Capacity);
        string title = sb.ToString();
        if (title.IndexOf(titleSubstring, StringComparison.OrdinalIgnoreCase) < 0) return true;
        RECT r;
        if (!GetWindowRect(hWnd, out r) || r.Right <= r.Left || r.Bottom <= r.Top) return true;
        if (fallback == IntPtr.Zero) fallback = hWnd;
        bool intersectsMon = Math.Min(monLeft + monWidth, r.Right) > Math.Max(monLeft, r.Left)
          && Math.Min(monTop + monHeight, r.Bottom) > Math.Max(monTop, r.Top);
        if (intersectsMon) {
          best = hWnd;
          return false;
        }
        return true;
      }, IntPtr.Zero);

      IntPtr chosen = best != IntPtr.Zero ? best : fallback;
      if (chosen != IntPtr.Zero) {
        AutomationElement winEl = AutomationElement.FromHandle(chosen);
        if (winEl != null) return winEl;
      }

      AutomationElementCollection rootKids = AutomationElement.RootElement.FindAll(TreeScope.Children, Condition.TrueCondition);
      foreach (AutomationElement child in rootKids) {
        try {
          AutomationElement.AutomationElementInformation cur = child.Current;
          string name = cur.Name ?? "";
          if (!cur.IsOffscreen && name.IndexOf(titleSubstring, StringComparison.OrdinalIgnoreCase) >= 0) {
            return child;
          }
        } catch {
        }
      }

      throw new Exception("Window not found matching: " + titleSubstring);
    }

    private static List<UiElementInfo> Traverse(AutomationElement target, int monLeft, int monTop, int monWidth, int monHeight, out bool sawDocument) {
      sawDocument = false;
      TreeWalker walker = TreeWalker.ControlViewWalker;
      Queue<AutomationElement> q = new Queue<AutomationElement>();
      q.Enqueue(target);
      int visited = 0;
      int startTick = Environment.TickCount;
      List<UiElementInfo> tier1 = new List<UiElementInfo>();
      List<UiElementInfo> tier2 = new List<UiElementInfo>();

      while (q.Count > 0 && visited < 4000 && unchecked(Environment.TickCount - startTick) < 4500) {
        AutomationElement el = q.Dequeue();
        visited++;
        bool isRoot = (visited == 1);

        AutomationElement.AutomationElementInformation cur;
        try {
          cur = el.Current;
        } catch {
          continue;
        }

        string ct = cur.ControlType != null ? cur.ControlType.ProgrammaticName : "";
        if (ct.StartsWith("ControlType.", StringComparison.Ordinal)) {
          ct = ct.Substring("ControlType.".Length);
        }
        if (ct == "Document") sawDocument = true;

        bool offscreen = cur.IsOffscreen;
        if (!isRoot && offscreen) continue;

        if (q.Count < 8000) {
          try {
            AutomationElement ch = walker.GetFirstChild(el);
            while (ch != null && q.Count < 8000) {
              q.Enqueue(ch);
              ch = walker.GetNextSibling(ch);
            }
          } catch {
          }
        }

        if (isRoot || !cur.IsEnabled) continue;

        Rect r = cur.BoundingRectangle;
        if (r.IsEmpty || double.IsNaN(r.X) || double.IsNaN(r.Y) || double.IsInfinity(r.Width) || double.IsInfinity(r.Height)) continue;
        if (r.Width <= 0 || r.Height <= 0) continue;

        double ix1 = Math.Max(monLeft, r.Left);
        double iy1 = Math.Max(monTop, r.Top);
        double ix2 = Math.Min(monLeft + monWidth, r.Right);
        double iy2 = Math.Min(monTop + monHeight, r.Bottom);
        if (ix2 <= ix1 || iy2 <= iy1) continue;

        int bx = Math.Max(0, Math.Min(monWidth - 1, (int)Math.Round(ix1 - monLeft)));
        int by = Math.Max(0, Math.Min(monHeight - 1, (int)Math.Round(iy1 - monTop)));
        int bw = Math.Max(1, Math.Min(monWidth - bx, (int)Math.Round(ix2 - ix1)));
        int bh = Math.Max(1, Math.Min(monHeight - by, (int)Math.Round(iy2 - iy1)));
        int cx = Math.Max(0, Math.Min(monWidth - 1, bx + bw / 2));
        int cy = Math.Max(0, Math.Min(monHeight - 1, by + bh / 2));

        string aid = cur.AutomationId ?? "";
        string name = Truncate(cur.Name, 120);

        if (SkippedContainers.Contains(ct)) continue;
        if (ct == "Document" && aid == "RootWebArea") continue;

        bool isInteractive = InteractiveTypes.Contains(ct);
        if (!isInteractive && name.Length == 0 && aid.Length == 0) continue;

        UiElementInfo item = new UiElementInfo {
          id = 0,
          name = name,
          controlType = ct,
          automationId = aid,
          bounds = new UiBox { x = bx, y = by, width = bw, height = bh },
          center = new UiPoint { x = cx, y = cy }
        };

        if (isInteractive) tier1.Add(item);
        else tier2.Add(item);
      }

      List<UiElementInfo> result = new List<UiElementInfo>(200);
      for (int i = 0; i < tier1.Count && result.Count < 200; i++) result.Add(tier1[i]);
      for (int i = 0; i < tier2.Count && result.Count < 200; i++) result.Add(tier2[i]);

      result.Sort((a, b) => {
        int dy = a.bounds.y.CompareTo(b.bounds.y);
        if (dy != 0) return dy;
        int dx = a.bounds.x.CompareTo(b.bounds.x);
        return dx != 0 ? dx : a.bounds.width.CompareTo(b.bounds.width);
      });

      for (int i = 0; i < result.Count; i++) result[i].id = i + 1;
      return result;
    }

    public static UiaResult ExtractElements(string titleSubstring, int monLeft, int monTop, int monWidth, int monHeight) {
      AutomationElement target = FindTargetWindow(titleSubstring, monLeft, monTop, monWidth, monHeight);
      string winTitle = "";
      string cls = "";
      try {
        winTitle = Truncate(target.Current.Name, 120);
        cls = target.Current.ClassName ?? "";
      } catch {
      }

      bool sawDocument;
      List<UiElementInfo> items = Traverse(target, monLeft, monTop, monWidth, monHeight, out sawDocument);
      if (cls.StartsWith("Chrome_WidgetWin", StringComparison.Ordinal) && !sawDocument) {
        Thread.Sleep(250);
        items = Traverse(target, monLeft, monTop, monWidth, monHeight, out sawDocument);
      }

      return new UiaResult {
        windowTitle = winTitle,
        elements = items.ToArray()
      };
    }
  }
}
"@
}
}

$script:opened = $false
$script:monitors = @()
$script:selected = 0
$script:lastElements = @()
$script:lastElementsMonitor = $null
$script:hasLastElements = $false

function Get-AllScreens {
  return @([System.Windows.Forms.Screen]::AllScreens)
}

function Initialize-Monitors {
  $screens = @(Get-AllScreens | Sort-Object `
    @{ Expression = { if ($_.Primary) { 0 } else { 1 } } }, `
    @{ Expression = { $_.Bounds.X } }, `
    @{ Expression = { $_.Bounds.Y } })
  if ($screens.Count -eq 0) {
    throw 'No monitor was found'
  }
  $list = @()
  for ($i = 0; $i -lt $screens.Count; $i++) {
    $s = $screens[$i]
    $list += @{
      id = $i
      deviceName = [string]$s.DeviceName
      primary = [bool]$s.Primary
      left = [int]$s.Bounds.Left
      top = [int]$s.Bounds.Top
      width = [int]$s.Bounds.Width
      height = [int]$s.Bounds.Height
    }
  }
  $script:monitors = $list
}

function Get-MonitorsMetadata {
  $meta = New-Object System.Collections.ArrayList
  foreach ($m in $script:monitors) {
    [void]$meta.Add(@{
      id = $m.id
      deviceName = $m.deviceName
      primary = $m.primary
      left = $m.left
      top = $m.top
      width = $m.width
      height = $m.height
    })
  }
  return ,$meta
}

function Select-Monitor($index) {
  if ($null -eq $index -or $index -is [bool] -or -not ($index -is [int] -or $index -is [long])) {
    throw 'Unknown monitor; use IDs from list_monitors in this session'
  }
  $idx = [int]$index
  if ($idx -lt 0 -or $idx -ge $script:monitors.Count) {
    throw 'Unknown monitor; use IDs from list_monitors in this session'
  }
  $script:selected = $idx
  return $script:monitors[$idx]
}

function Validate-Point($index, [double]$x, [double]$y) {
  $m = Select-Monitor $index
  if ($x -lt 0 -or $x -ge $m.width -or $y -lt 0 -or $y -ge $m.height) {
    throw 'Coordinates outside the selected monitor screenshot'
  }
  return $m
}

function Draw-Marks($g, $elements, [int]$monWidth, [int]$monHeight) {
  if ($null -eq $elements -or $elements.Count -eq 0) { return }
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(230, 220, 38, 38), 2)
  $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(235, 185, 28, 28))
  $textBrush = [System.Drawing.Brushes]::White
  $font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold)
  try {
    foreach ($el in $elements) {
      $bx = [int]$el.bounds.x
      $by = [int]$el.bounds.y
      $bw = [int]$el.bounds.width
      $bh = [int]$el.bounds.height
      $rw = [Math]::Max(1, [Math]::Min($monWidth - $bx - 1, $bw))
      $rh = [Math]::Max(1, [Math]::Min($monHeight - $by - 1, $bh))
      $g.DrawRectangle($pen, $bx, $by, $rw, $rh)
      $label = [string]$el.id
      $sz = $g.MeasureString($label, $font)
      $lw = [int][Math]::Ceiling($sz.Width) + 4
      $lh = [int][Math]::Ceiling($sz.Height)
      $lx = [Math]::Max(0, [Math]::Min($monWidth - $lw, $bx))
      $ly = if (($by - $lh) -ge 0) { $by - $lh } else { [Math]::Min($monHeight - $lh, $by) }
      $g.FillRectangle($bgBrush, $lx, $ly, $lw, $lh)
      $g.DrawString($label, $font, $textBrush, ($lx + 2), $ly)
    }
  } finally {
    $font.Dispose()
    $bgBrush.Dispose()
    $pen.Dispose()
  }
}

function Extract-Elements($windowFilter) {
  $m = $script:monitors[$script:selected]
  $res = [EchoFlowWin.UiaHelper]::ExtractElements($windowFilter, [int]$m.left, [int]$m.top, [int]$m.width, [int]$m.height)
  $list = New-Object System.Collections.ArrayList
  foreach ($el in $res.elements) {
    [void]$list.Add(@{
      id = [int]$el.id
      name = [string]$el.name
      controlType = [string]$el.controlType
      automationId = [string]$el.automationId
      bounds = @{
        x = [int]$el.bounds.x
        y = [int]$el.bounds.y
        width = [int]$el.bounds.width
        height = [int]$el.bounds.height
      }
      center = @{
        x = [int]$el.center.x
        y = [int]$el.center.y
      }
    })
  }
  $script:lastElements = $list
  $script:lastElementsMonitor = $script:selected
  $script:hasLastElements = $true
  return @{
    windowTitle = [string]$res.windowTitle
    elements = $list
  }
}

function Invoke-CaptureBitmap($m, [bool]$DrawMarks = $false, [string]$Format = 'png', [int]$Quality = 80, [double]$Scale = 1.0) {
  $bmp = New-Object System.Drawing.Bitmap($m.width, $m.height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $scaledBmp = $null
  $sg = $null
  try {
    $g.CopyFromScreen($m.left, $m.top, 0, 0, (New-Object System.Drawing.Size($m.width, $m.height)))
    if ($DrawMarks) {
      Draw-Marks $g $script:lastElements $m.width $m.height
    }
    $targetBmp = $bmp
    if ($Scale -lt 1.0) {
      $outW = [Math]::Max(1, [int][Math]::Round($m.width * $Scale))
      $outH = [Math]::Max(1, [int][Math]::Round($m.height * $Scale))
      $scaledBmp = New-Object System.Drawing.Bitmap($outW, $outH)
      $sg = [System.Drawing.Graphics]::FromImage($scaledBmp)
      $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
      $sg.DrawImage($bmp, 0, 0, $outW, $outH)
      $targetBmp = $scaledBmp
    }
    $ms = New-Object System.IO.MemoryStream
    try {
      if ($Format -eq 'jpeg') {
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        $encParams = New-Object System.Drawing.Imaging.EncoderParameters(1)
        $encParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$Quality)
        $targetBmp.Save($ms, $codec, $encParams)
        $encParams.Dispose()
      } else {
        $targetBmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      }
      $b64 = [Convert]::ToBase64String($ms.ToArray())
    } finally {
      $ms.Dispose()
    }
  } finally {
    if ($null -ne $sg) { $sg.Dispose() }
    if ($null -ne $scaledBmp) { $scaledBmp.Dispose() }
    $g.Dispose()
    $bmp.Dispose()
  }
  return $b64
}

function Capture-Screen([bool]$DrawMarks = $false, [string]$Format = 'png', [int]$Quality = 80, [double]$Scale = 1.0) {
  if (-not $script:opened -or $script:monitors.Count -eq 0) {
    throw 'Call open first'
  }
  $m = $script:monitors[$script:selected]
  $b64 = Invoke-CaptureBitmap $m $DrawMarks $Format $Quality $Scale
  $outW = if ($Scale -lt 1.0) { [Math]::Max(1, [int][Math]::Round($m.width * $Scale)) } else { $m.width }
  $outH = if ($Scale -lt 1.0) { [Math]::Max(1, [int][Math]::Round($m.height * $Scale)) } else { $m.height }
  $mime = if ($Format -eq 'jpeg') { 'image/jpeg' } else { 'image/png' }
  return @{
    ok = $true
    image = $b64
    width = $outW
    height = $outH
    imageWidth = $outW
    imageHeight = $outH
    coordinateWidth = $m.width
    coordinateHeight = $m.height
    logicalWidth = $m.width
    logicalHeight = $m.height
    scale = $Scale
    format = $Format
    mimeType = $mime
    monitor = $script:selected
    monitors = (Get-MonitorsMetadata)
    coordinateSpace = 'screenshot-pixels'
    backend = 'win32-user32'
    dpiAwareness = $script:dpiAwareness
    grantedDevices = 3
    inputGranted = $true
  }
}

function Move-Pointer([double]$x, [double]$y, $index = $null) {
  $targetIndex = if ($null -eq $index) { $script:selected } else { $index }
  $m = Validate-Point $targetIndex $x $y
  $px = [Math]::Min($m.width - 1, [Math]::Max(0, [int][Math]::Round($x)))
  $py = [Math]::Min($m.height - 1, [Math]::Max(0, [int][Math]::Round($y)))
  $absX = $m.left + $px
  $absY = $m.top + $py
  if (-not (Invoke-SetCursorPos $absX $absY)) {
    $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
    throw "SetCursorPos($absX, $absY) failed (Win32 error $err)"
  }
}

function Send-UnicodeChar([char]$ch) {
  if ($ch -eq "`n") {
    $enterInputs = [EchoFlowWin.INPUT[]]@(
      (New-KeyInput 0x0D 0 0),
      (New-KeyInput 0x0D 0 2)
    )
    Send-Inputs $enterInputs
    return
  }
  $inputs = [EchoFlowWin.INPUT[]]@(
    (New-KeyInput 0 ([uint16]$ch) 4),
    (New-KeyInput 0 ([uint16]$ch) 6)
  )
  Send-Inputs $inputs
}

function Write-Reply([hashtable]$payload) {
  $image = $null
  if ($payload.ContainsKey('image')) {
    $image = [string]$payload['image']
    $payload.Remove('image')
  }
  $json = $payload | ConvertTo-Json -Compress -Depth 6
  if ($null -ne $image) {
    $json = $json.Substring(0, $json.Length - 1) + ',"image":"' + $image + '"}'
  }
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

function Resolve-CaptureOptions($a, [int]$defaultSettleMs = 150) {
  $fmt = if ($null -ne $a.format) { [string]$a.format } else { 'png' }
  if ($fmt -ne 'png' -and $fmt -ne 'jpeg') {
    throw 'format must be png or jpeg'
  }
  $quality = if ($null -ne $a.quality) { [int]$a.quality } else { 80 }
  if ($quality -lt 1 -or $quality -gt 100) {
    throw 'quality must be between 1 and 100'
  }
  $scale = if ($null -ne $a.scale) { [double]$a.scale } else { 1.0 }
  if ($scale -le 0 -or $scale -gt 1.0) {
    throw 'scale must be > 0 and <= 1'
  }
  $settleMs = if ($null -ne $a.settleMs) { [int]$a.settleMs } else { $defaultSettleMs }
  if ($settleMs -lt 0 -or $settleMs -gt 5000) {
    throw 'settleMs must be between 0 and 5000'
  }
  return @{ format = $fmt; quality = $quality; scale = $scale; settleMs = $settleMs }
}

function Invoke-Action($a) {
  $act = [string]$a.action
  if ($act -eq 'open') {
    $cap = Resolve-CaptureOptions $a 0
    Initialize-Monitors
    $script:opened = $true
    $script:lastElements = @()
    $script:lastElementsMonitor = $null
    $script:hasLastElements = $false
    $initialMonitor = if ($null -ne $a.monitor) { $a.monitor } else { 0 }
    [void](Select-Monitor $initialMonitor)
    if ($cap.settleMs -gt 0) { Start-Sleep -Milliseconds $cap.settleMs }
    return Capture-Screen $false $cap.format $cap.quality $cap.scale
  }
  if ($act -eq 'close' -or $act -eq 'stop') {
    Release-TrackedInputs
    if ($act -eq 'stop') { Release-HeldInputs }
    $script:opened = $false
    $script:monitors = @()
    $script:selected = 0
    $script:lastElements = @()
    $script:lastElementsMonitor = $null
    $script:hasLastElements = $false
    if ($act -eq 'stop') {
      return @{ ok = $true; stopped = $true; closed = $true; dpiAwareness = $script:dpiAwareness }
    }
    return @{ ok = $true; closed = $true; dpiAwareness = $script:dpiAwareness }
  }
  if (-not $script:opened) {
    throw 'Call open first'
  }
  $cap = Resolve-CaptureOptions $a 150
  if ($act -eq 'click_mark') {
    if ($null -eq $a.mark) {
      throw 'click_mark requires mark'
    }
    if (-not $script:hasLastElements -or $script:lastElements.Count -eq 0) {
      throw 'No elements captured; call elements first'
    }
    if ($null -ne $a.monitor -and [int]$a.monitor -ne [int]$script:lastElementsMonitor) {
      throw 'Last elements belong to a different monitor; call elements again'
    }
    $markNum = [int]$a.mark
    if ($markNum -lt 1 -or $markNum -gt $script:lastElements.Count) {
      throw "Mark $markNum out of range (1..$($script:lastElements.Count))"
    }
    [void](Select-Monitor $script:lastElementsMonitor)
    $targetEl = $script:lastElements[$markNum - 1]
    Move-Pointer ([double]$targetEl.center.x) ([double]$targetEl.center.y)
    Send-Inputs @((New-MouseInput 0x0002))
    try {
      Start-Sleep -Milliseconds 50
    } finally {
      Send-Inputs @((New-MouseInput 0x0004))
    }
    if ($cap.settleMs -gt 0) { Start-Sleep -Milliseconds $cap.settleMs }
    return Capture-Screen $false $cap.format $cap.quality $cap.scale
  }
  if ($act -eq 'select_monitor') {
    if ($null -eq $a.monitor) {
      throw 'select_monitor requires monitor'
    }
    [void](Select-Monitor $a.monitor)
    if ($cap.settleMs -gt 0) { Start-Sleep -Milliseconds $cap.settleMs }
    return Capture-Screen $false $cap.format $cap.quality $cap.scale
  } elseif ($null -ne $a.monitor) {
    [void](Select-Monitor $a.monitor)
  }
  if ($act -eq 'list_monitors') {
    if ($cap.settleMs -gt 0) { Start-Sleep -Milliseconds $cap.settleMs }
    return Capture-Screen $false $cap.format $cap.quality $cap.scale
  }
  if ($act -eq 'elements') {
    $elCap = Resolve-CaptureOptions $a 0
    $winFilter = if ($null -ne $a.window) { [string]$a.window } else { $null }
    $drawMarks = ($null -ne $a.marks -and [bool]$a.marks)
    $extracted = Extract-Elements $winFilter
    if ($elCap.settleMs -gt 0) { Start-Sleep -Milliseconds $elCap.settleMs }
    $reply = Capture-Screen $drawMarks $elCap.format $elCap.quality $elCap.scale
    $reply['elements'] = $extracted.elements
    $reply['elementsCount'] = $extracted.elements.Count
    $reply['windowTitle'] = $extracted.windowTitle
    return $reply
  }
  if ($act -eq 'screenshot') {
    $drawMarks = ($null -ne $a.marks -and [bool]$a.marks)
    if ($drawMarks -and (-not $script:hasLastElements -or $script:lastElementsMonitor -ne $script:selected)) {
      [void](Extract-Elements $null)
    }
    if ($cap.settleMs -gt 0) { Start-Sleep -Milliseconds $cap.settleMs }
    return Capture-Screen $drawMarks $cap.format $cap.quality $cap.scale
  }
  $origin = $script:selected
  $dest = $origin
  if ($act -eq 'drag') {
    $dest = if ($null -ne $a.toMonitor) { $a.toMonitor } else { $origin }
    [void](Validate-Point $origin ([double]$a.x) ([double]$a.y))
    [void](Validate-Point $dest ([double]$a.toX) ([double]$a.toY))
    [void](Select-Monitor $origin)
  }
  if ($act -in @('click', 'double_click', 'right_click', 'move', 'drag') -or ($act -eq 'scroll' -and $null -ne $a.x -and $null -ne $a.y)) {
    Move-Pointer ([double]$a.x) ([double]$a.y)
  }
  if ($act -eq 'move_relative') {
    if ($null -eq $a.dx -or $null -eq $a.dy) {
      throw 'move_relative requires dx and dy'
    }
    $dx = [int][Math]::Round([double]$a.dx)
    $dy = [int][Math]::Round([double]$a.dy)
    Send-Inputs @((New-MouseMoveInput $dx $dy))
  } elseif ($act -in @('mouse_down', 'mouse_up')) {
    $btn = if ($null -ne $a.button) { [string]$a.button } else { 'left' }
    $flags = switch ($btn) {
      'left' { @([uint32]0x0002, [uint32]0x0004) }
      'right' { @([uint32]0x0008, [uint32]0x0010) }
      'middle' { @([uint32]0x0020, [uint32]0x0040) }
      default { throw "Unsupported button: $btn" }
    }
    $isDown = ($act -eq 'mouse_down')
    $flag = if ($isDown) { $flags[0] } else { $flags[1] }
    Send-Inputs @((New-MouseInput $flag))
    if ($isDown) {
      [void]$script:heldButtons.Add($btn)
    } else {
      [void]$script:heldButtons.Remove($btn)
    }
  } elseif ($act -in @('click', 'double_click', 'right_click', 'drag')) {
    $downFlag = if ($act -eq 'right_click') { [uint32]0x0008 } else { [uint32]0x0002 }
    $upFlag = if ($act -eq 'right_click') { [uint32]0x0010 } else { [uint32]0x0004 }
    $count = if ($act -eq 'double_click') { 2 } else { 1 }
    for ($i = 0; $i -lt $count; $i++) {
      Send-Inputs @((New-MouseInput $downFlag))
      try {
        if ($act -eq 'drag') {
          Start-Sleep -Milliseconds 30
          $m = $script:monitors[$origin]
          $nudge = if (([double]$a.x + 8) -lt $m.width) { 8 } else { -[Math]::Min(8, [double]$a.x) }
          Move-Pointer ([double]$a.x + $nudge) ([double]$a.y) $origin
          Start-Sleep -Milliseconds 50
          Move-Pointer ([double]$a.toX) ([double]$a.toY) $dest
        }
        Start-Sleep -Milliseconds 50
      } finally {
        Send-Inputs @((New-MouseInput $upFlag))
      }
    }
  } elseif ($act -eq 'type') {
    foreach ($ch in ([string]$a.text).ToCharArray()) {
      Send-UnicodeChar $ch
    }
  } elseif ($act -eq 'key') {
    $vks = @()
    foreach ($k in $a.keys) {
      $vks += (Resolve-VirtualKey ([string]$k))
    }
    $pressed = New-Object System.Collections.Generic.List[uint16]
    try {
      foreach ($vk in $vks) {
        Send-Inputs @((New-KeyInput $vk 0 0))
        $pressed.Add($vk)
      }
    } finally {
      for ($i = $pressed.Count - 1; $i -ge 0; $i--) {
        Send-Inputs @((New-KeyInput $pressed[$i] 0 2))
      }
    }
  } elseif ($act -in @('key_down', 'key_up')) {
    if ($null -eq $a.keys -or $a.keys.Count -ne 1) {
      throw "$act requires keys with exactly 1 key"
    }
    $vk = Resolve-VirtualKey ([string]$a.keys[0])
    $isDown = ($act -eq 'key_down')
    $flag = if ($isDown) { [uint32]0 } else { [uint32]2 }
    Send-Inputs @((New-KeyInput $vk 0 $flag))
    if ($isDown) {
      if (-not $script:heldKeys.Contains($vk)) {
        $script:heldKeys.Add($vk)
      }
    } else {
      [void]$script:heldKeys.Remove($vk)
    }
  } elseif ($act -eq 'scroll') {
    $dx = if ($null -ne $a.dx) { [int][Math]::Round([double]$a.dx) } else { 0 }
    $dy = if ($null -ne $a.dy) { [int][Math]::Round([double]$a.dy) } else { 0 }
    if ($dy -ne 0) {
      Send-Inputs @((New-MouseInput 0x0800 (-1 * $dy)))
    }
    if ($dx -ne 0) {
      Send-Inputs @((New-MouseInput 0x1000 $dx))
    }
  } elseif ($act -eq 'wait') {
    $ms = if ($null -ne $a.ms) { [int]$a.ms } else { 250 }
    Start-Sleep -Milliseconds $ms
  }
  if ($cap.settleMs -gt 0) { Start-Sleep -Milliseconds $cap.settleMs }
  return Capture-Screen $false $cap.format $cap.quality $cap.scale
}

if ($MyInvocation.InvocationName -ne '.' -and $env:ECHOFLOW_WIN32_LIB_ONLY -ne '1') {
  try {
    while ($null -ne ($line = [Console]::In.ReadLine())) {
      if ([string]::IsNullOrWhiteSpace($line)) { continue }
      try {
        $cmd = $line | ConvertFrom-Json
        $reply = Invoke-Action $cmd
        Write-Reply $reply
        if ([string]$cmd.action -eq 'stop') { break }
      } catch {
        Release-TrackedInputs
        $script:opened = $false
        $script:monitors = @()
        $script:selected = 0
        $script:lastElements = @()
        $script:lastElementsMonitor = $null
        $script:hasLastElements = $false
        Write-Reply @{ ok = $false; error = $_.Exception.Message; dpiAwareness = $script:dpiAwareness }
      }
    }
  } finally {
    Release-TrackedInputs
  }
}
