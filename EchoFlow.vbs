Option Explicit
Dim fso, shell, repoRoot, nodeExe, readyMarker, distMarker, nodeCandidates, cand, cmd

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

repoRoot = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = repoRoot

readyMarker = fso.BuildPath(repoRoot, "node_modules\@modelcontextprotocol\sdk\package.json")
distMarker = fso.BuildPath(repoRoot, "dist\index.js")

nodeCandidates = Array( _
  shell.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe"), _
  shell.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\nodejs\node.exe"), _
  shell.ExpandEnvironmentStrings("%USERPROFILE%\scoop\shims\node.exe") _
)

nodeExe = ""
For Each cand In nodeCandidates
  If fso.FileExists(cand) Then
    nodeExe = cand
    Exit For
  End If
Next

If fso.FileExists(readyMarker) And fso.FileExists(distMarker) And nodeExe <> "" Then
  cmd = """" & nodeExe & """ """ & fso.BuildPath(repoRoot, "app\desktop.mjs") & """"
  shell.Run cmd, 0, False
Else
  cmd = "cmd.exe /c """"" & fso.BuildPath(repoRoot, "EchoFlow.cmd") & """"""
  shell.Run cmd, 1, False
End If
