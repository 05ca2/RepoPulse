' RepoPulse 桌面启动器：隐藏拉起核心与网关服务，再以 Edge 应用模式打开独立窗口
Option Explicit

Dim fso, shell, rootDir, edgePath, profileDir

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

' 项目根目录 = 本脚本所在 desktop 目录的上级（避免硬编码中文路径）
rootDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
profileDir = rootDir & "\data\edge-profile"
If Not fso.FolderExists(profileDir) Then fso.CreateFolder profileDir

shell.CurrentDirectory = rootDir

' 检测服务是否已监听；未运行才拉起，避免重复实例占用端口
If Not PortOpen("http://127.0.0.1:3000/health") Then
  shell.Run "cmd /c node src\server.js", 0, False
End If
If Not PortOpen("http://127.0.0.1:8787/health") Then
  shell.Run "cmd /c node src\gateway\gateway.js", 0, False
End If

' 给服务一点启动时间
WScript.Sleep 1500

' 优先找 Edge，找不到退回 Chrome
edgePath = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
If Not fso.FileExists(edgePath) Then edgePath = "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
If Not fso.FileExists(edgePath) Then
  edgePath = "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
End If
If Not fso.FileExists(edgePath) Then
  MsgBox "RepoPulse: Edge/Chrome not found.", 16, "RepoPulse"
  WScript.Quit 1
End If

' --app 模式 = 独立窗口，无地址栏无标签页；独立 profile = 不与日常浏览器共享会话
shell.Run """" & edgePath & """ --app=http://127.0.0.1:3000 --window-size=1300,840 --user-data-dir=""" & profileDir & """", 1, False

Function PortOpen(url)
  On Error Resume Next
  Dim http
  Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  http.Open "GET", url, False
  http.SetTimeouts 1000, 1000, 1000, 1000
  http.Send
  PortOpen = (http.Status = 200)
  If Err.Number <> 0 Then PortOpen = False
  On Error GoTo 0
End Function
