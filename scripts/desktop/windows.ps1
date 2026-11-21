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
    public static INPUT Key(ushort vk, ushort scan, uint flags) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  }
}
"@
}

function New-MouseInput([uint32]$flags, [int]$mouseData = 0) {
  return [EchoFlowWin.Native]::Mouse($flags, $mouseData)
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
  foreach ($btn in @($script:heldButtons)) {
    $upFlag = if ($btn -eq 'right') { [uint32]0x0010 } elseif ($btn -eq 'middle') { [uint32]0x0040 } else { [uint32]0x0004 }
    try { Send-Inputs @((New-MouseInput $upFlag)) $true } catch {}
  }
  $script:heldButtons.Clear()
  for ($i = $script:heldKeys.Count - 1; $i -ge 0; $i--) {
    try { Send-Inputs @((New-KeyInput $script:heldKeys[$i] 0 2)) $true } catch {}
  }
  $script:heldKeys.Clear()
}

function Release-HeldInputs {
  Release-TrackedInputs
  $inputs = [EchoFlowWin.INPUT[]]@(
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
    (New-MouseInput 0x0040),      # MOUSEEVENTF_MIDDLEUP
    (New-MouseInput 0x0010)       # MOUSEEVENTF_RIGHTUP
  )
  Send-Inputs $inputs $true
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

function Invoke-CaptureBitmap($m, [bool]$DrawMarks = $false, [string]$Fmt = 'png', [int]$Quality = 75, $Crop = $null, [bool]$DrawGrid = $false) {
  $capX = $m.left
  $capY = $m.top
  $capW = $m.width
  $capH = $m.height
  $ox = 0
  $oy = 0
  if ($null -ne $Crop) {
    $ox = [Math]::Max(0, [Math]::Min($m.width - 1, [int]$Crop.x))
    $oy = [Math]::Max(0, [Math]::Min($m.height - 1, [int]$Crop.y))
    $capW = [Math]::Max(1, [Math]::Min($m.width - $ox, [int]$Crop.width))
    $capH = [Math]::Max(1, [Math]::Min($m.height - $oy, [int]$Crop.height))
    $capX = $m.left + $ox
    $capY = $m.top + $oy
  }
  $bmp = New-Object System.Drawing.Bitmap($capW, $capH)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($capX, $capY, 0, 0, (New-Object System.Drawing.Size($capW, $capH)))
    if ($DrawMarks -and $null -eq $Crop) {
      Draw-Marks $g $script:lastElements $m.width $m.height
    }
    if ($DrawGrid) {
      $gridPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(140, 0, 220, 255), 1)
      $gridFont = New-Object System.Drawing.Font('Segoe UI', 8, [System.Drawing.FontStyle]::Bold)
      $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(165, 0, 0, 0))
      $fgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(240, 0, 255, 255))
      try {
        for ($c = 0; $c -lt 4; $c++) {
          $lx = [int][Math]::Floor($c * $capW / 4)
          if ($c -gt 0) { $g.DrawLine($gridPen, $lx, 0, $lx, $capH) }
          for ($r = 0; $r -lt 4; $r++) {
            $ly = [int][Math]::Floor($r * $capH / 4)
            if ($c -eq 0 -and $r -gt 0) { $g.DrawLine($gridPen, 0, $ly, $capW, $ly) }
            $cxAbs = [int][Math]::Floor($ox + ($c + 0.5) * $capW / 4)
            $cyAbs = [int][Math]::Floor($oy + ($r + 0.5) * $capH / 4)
            $lbl = "$([char](65 + $c))$($r + 1):$cxAbs,$cyAbs"
            $sz = $g.MeasureString($lbl, $gridFont)
            $g.FillRectangle($bgBrush, ($lx + 4), ($ly + 4), ([int]$sz.Width + 4), ([int]$sz.Height + 2))
            $g.DrawString($lbl, $gridFont, $fgBrush, ($lx + 6), ($ly + 5))
          }
        }
      } finally {
        $fgBrush.Dispose(); $bgBrush.Dispose(); $gridFont.Dispose(); $gridPen.Dispose()
      }
    }
    $ms = New-Object System.IO.MemoryStream
    try {
      if ($Fmt -eq 'jpeg') {
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        $encParams = New-Object System.Drawing.Imaging.EncoderParameters(1)
        $encParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$Quality)
        $bmp.Save($ms, $codec, $encParams)
      } else {
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      }
      $b64 = [Convert]::ToBase64String($ms.ToArray())
    } finally {
      $ms.Dispose()
    }
  } finally {
    $g.Dispose()
    $bmp.Dispose()
  }
  return @{ b64 = $b64; width = $capW; height = $capH; crop = if ($null -ne $Crop) { @{ x = $ox; y = $oy; width = $capW; height = $capH } } else { $null } }
}

function Capture-Screen([bool]$DrawMarks = $false, [string]$Fmt = 'png', [int]$Quality = 75, $Crop = $null, [bool]$DrawGrid = $false) {
  if (-not $script:opened -or $script:monitors.Count -eq 0) {
    throw 'Call open first'
  }
  $m = $script:monitors[$script:selected]
  $outFmt = if ($Fmt -eq 'jpeg') { 'jpeg' } else { 'png' }
  $mimeType = if ($outFmt -eq 'jpeg') { 'image/jpeg' } else { 'image/png' }
  $cap = Invoke-CaptureBitmap $m $DrawMarks $outFmt $Quality $Crop $DrawGrid
  $reply = @{
    ok = $true
    image = $cap.b64
    width = $cap.width
    height = $cap.height
    coordinateWidth = $m.width
    coordinateHeight = $m.height
    logicalWidth = $m.width
    logicalHeight = $m.height
    format = $outFmt
    mimeType = $mimeType
    monitor = $script:selected
    monitors = (Get-MonitorsMetadata)
    coordinateSpace = 'screenshot-pixels'
    backend = 'win32-user32'
    dpiAwareness = $script:dpiAwareness
    grantedDevices = 3
    inputGranted = $true
  }
  if ($null -ne $cap.crop) { $reply['crop'] = $cap.crop }
  return $reply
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

function Resolve-VirtualKey([string]$key) {
  $map = @{
    Enter = 0x0D; Tab = 0x09; Escape = 0x1B; Backspace = 0x08; Delete = 0x2E; Space = 0x20
    Left = 0x25; Up = 0x26; Right = 0x27; Down = 0x28; Home = 0x24; End = 0x23
    Control = 0x11; Shift = 0x10; Alt = 0x12
  }
  if ($map.ContainsKey($key)) { return [uint16]$map[$key] }
  if ($key.Length -eq 1) {
    $upper = $key.ToUpperInvariant()
    $code = [int][char]$upper
    if (($code -ge 48 -and $code -le 57) -or ($code -ge 65 -and $code -le 90)) {
      return [uint16]$code
    }
  }
  throw "Unsupported key: $key"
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

function Invoke-Action($a) {
  $act = [string]$a.action
  if ($act -eq 'open') {
    Initialize-Monitors
    $script:opened = $true
    $script:lastElements = @()
    $script:lastElementsMonitor = $null
    $script:hasLastElements = $false
    $initialMonitor = if ($null -ne $a.monitor) { $a.monitor } else { 0 }
    [void](Select-Monitor $initialMonitor)
    return Capture-Screen
  }
  if ($act -eq 'close' -or $act -eq 'stop') {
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
    Start-Sleep -Milliseconds 150
    return Capture-Screen
  }
  if ($act -eq 'select_monitor') {
    if ($null -eq $a.monitor) {
      throw 'select_monitor requires monitor'
    }
    [void](Select-Monitor $a.monitor)
    return Capture-Screen
  } elseif ($null -ne $a.monitor) {
    [void](Select-Monitor $a.monitor)
  }
  if ($act -eq 'list_monitors') {
    return Capture-Screen
  }
  if ($act -eq 'elements') {
    $winFilter = if ($null -ne $a.window) { [string]$a.window } else { $null }
    $drawMarks = ($null -ne $a.marks -and [bool]$a.marks)
    $extracted = Extract-Elements $winFilter
    $reply = Capture-Screen $drawMarks
    $reply['elements'] = $extracted.elements
    $reply['elementsCount'] = $extracted.elements.Count
    $reply['windowTitle'] = $extracted.windowTitle
    return $reply
  }
  $fmt = if ($null -ne $a.format -and [string]$a.format -eq 'jpeg') { 'jpeg' } else { 'png' }
  $quality = if ($null -ne $a.quality) { [int]$a.quality } else { 75 }
  $drawGrid = ($null -ne $a.grid -and [bool]$a.grid)
  if ($act -eq 'screenshot') {
    $drawMarks = ($null -ne $a.marks -and [bool]$a.marks)
    if ($drawMarks -and (-not $script:hasLastElements -or $script:lastElementsMonitor -ne $script:selected)) {
      [void](Extract-Elements $null)
    }
    return Capture-Screen $drawMarks $fmt $quality $a.crop $drawGrid
  }
  $origin = $script:selected
  $dest = $origin
  if ($act -eq 'drag') {
    $dest = if ($null -ne $a.toMonitor) { $a.toMonitor } else { $origin }
    [void](Validate-Point $origin ([double]$a.x) ([double]$a.y))
    [void](Validate-Point $dest ([double]$a.toX) ([double]$a.toY))
    [void](Select-Monitor $origin)
  }
  if ($act -eq 'move_relative') {
    $relInput = [EchoFlowWin.Native]::Mouse(0x0001, 0)
    $relInput.u.mi.dx = [int][Math]::Round([double]$a.dx)
    $relInput.u.mi.dy = [int][Math]::Round([double]$a.dy)
    Send-Inputs @($relInput)
  } elseif ($act -eq 'mouse_down' -or $act -eq 'mouse_up') {
    $btn = [string]$a.button
    $flag = if ($act -eq 'mouse_down') {
      if ($btn -eq 'right') { [uint32]0x0008 } elseif ($btn -eq 'middle') { [uint32]0x0020 } else { [uint32]0x0002 }
    } else {
      if ($btn -eq 'right') { [uint32]0x0010 } elseif ($btn -eq 'middle') { [uint32]0x0040 } else { [uint32]0x0004 }
    }
    Send-Inputs @((New-MouseInput $flag))
    if ($act -eq 'mouse_down') { [void]$script:heldButtons.Add($btn) } else { [void]$script:heldButtons.Remove($btn) }
  } elseif ($act -eq 'key_down' -or $act -eq 'key_up') {
    $vk = Resolve-VirtualKey ([string]$a.keys[0])
    $kflag = if ($act -eq 'key_down') { [uint32]0 } else { [uint32]2 }
    Send-Inputs @((New-KeyInput $vk 0 $kflag))
    if ($act -eq 'key_down') {
      if (-not $script:heldKeys.Contains($vk)) { $script:heldKeys.Add($vk) }
    } else {
      [void]$script:heldKeys.Remove($vk)
    }
  }
  if ($act -in @('click', 'double_click', 'right_click', 'move', 'drag') -or ($act -eq 'scroll' -and $null -ne $a.x -and $null -ne $a.y)) {
    Move-Pointer ([double]$a.x) ([double]$a.y)
  }
  if ($act -in @('click', 'double_click', 'right_click', 'drag')) {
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
  } elseif ($act -eq 'watch_roi') {
    $timeoutMs = if ($null -ne $a.timeoutMs) { [int]$a.timeoutMs } else { 1500 }
    $holdVks = @()
    if ($null -ne $a.holdKeys) {
      foreach ($hk in $a.holdKeys) { $holdVks += (Resolve-VirtualKey ([string]$hk)) }
    }
    $baseCap = Capture-Screen $false 'png' 75 $a.roi $false
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $triggered = $false
    $pressedWatch = New-Object System.Collections.Generic.List[uint16]
    try {
      foreach ($vk in $holdVks) {
        Send-Inputs @((New-KeyInput $vk 0 0))
        $pressedWatch.Add($vk)
      }
      while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
        $curCap = Capture-Screen $false 'png' 75 $a.roi $false
        if ($curCap.image -ne $baseCap.image) {
          $triggered = $true
          break
        }
        Start-Sleep -Milliseconds 25
      }
    } finally {
      for ($i = $pressedWatch.Count - 1; $i -ge 0; $i--) {
        Send-Inputs @((New-KeyInput $pressedWatch[$i] 0 2))
      }
    }
    $out = Capture-Screen $false $fmt $quality $null $drawGrid
    $out['triggered'] = $triggered
    $out['elapsedMs'] = [int]$sw.ElapsedMilliseconds
    return $out
  }
  $doCapture = ($null -eq $a.capture) -or [bool]$a.capture
  $readOnlyAction = $act -in @('screenshot', 'list_monitors', 'select_monitor', 'elements', 'wait')
  $settleMs = if ($null -ne $a.settleMs) { [int]$a.settleMs } elseif (-not $doCapture -or $readOnlyAction) { 0 } else { 150 }
  if ($settleMs -gt 0) {
    Start-Sleep -Milliseconds $settleMs
  }
  if ($null -ne $a.expect -and $a.expect.kind -eq 'window_title_contains') {
    $fgTitle = Get-ForegroundWindowTitle
    if ($null -eq $fgTitle -or $fgTitle.IndexOf([string]$a.expect.text, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
      $failReply = Capture-Screen $false $fmt $quality $null $drawGrid
      $failReply['status'] = 'expectation_failed'
      $failReply['error'] = "Foreground window title '$fgTitle' did not contain '$($a.expect.text)'"
      return $failReply
    }
  }
  if (-not $doCapture) {
    return @{ ok = $true; captured = $false; monitor = $script:selected; dpiAwareness = $script:dpiAwareness }
  }
  return Capture-Screen $false $fmt $quality $null $drawGrid
}

if ($MyInvocation.InvocationName -ne '.' -and $env:ECHOFLOW_WIN32_LIB_ONLY -ne '1') {
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    try {
      $cmd = $line | ConvertFrom-Json
      $reply = Invoke-Action $cmd
      Write-Reply $reply
      if ([string]$cmd.action -eq 'stop') { break }
    } catch {
      $script:opened = $false
      $script:monitors = @()
      $script:selected = 0
      $script:lastElements = @()
      $script:lastElementsMonitor = $null
      $script:hasLastElements = $false
      Write-Reply @{ ok = $false; error = $_.Exception.Message; dpiAwareness = $script:dpiAwareness }
    }
  }
}
