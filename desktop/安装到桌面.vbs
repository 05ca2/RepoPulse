' 把 RepoPulse.exe 复制到桌面（双击本文件即可；图标已内嵌在 exe 里）
' 说明：早期版本用快捷方式，部分机器上 WScript 创建快捷方式会被安全软件拦截，
' 因此改为直接复制 exe —— 双击桌面 RepoPulse.exe 就能启动，图标是 RepoPulse logo。
Option Explicit

Dim fso, shell, rootDir, desktopDir, srcExe, dstExe
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

rootDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
desktopDir = shell.SpecialFolders("Desktop")

If fso.FileExists(rootDir & "\desktop\RepoPulse.exe") Then
  srcExe = rootDir & "\desktop\RepoPulse.exe"
ElseIf fso.FileExists(rootDir & "\RepoPulse.exe") Then
  srcExe = rootDir & "\RepoPulse.exe"
Else
  MsgBox "找不到 RepoPulse.exe。" & vbCrLf & vbCrLf & _
         "请确认本文件位于项目的 desktop 文件夹内，且 desktop\RepoPulse.exe 存在。" & vbCrLf & _
         "如已被删除，在项目目录运行：node desktop/build-exe.js", 16, "RepoPulse 安装失败"
  WScript.Quit 1
End If

dstExe = desktopDir & "\RepoPulse.exe"

On Error Resume Next
fso.CopyFile srcExe, dstExe, True
If Err.Number <> 0 Then
  MsgBox "复制到桌面失败：" & Err.Description & vbCrLf & vbCrLf & _
         "可以手动把下面这个文件拖到桌面：" & vbCrLf & srcExe, 16, "RepoPulse 安装失败"
  WScript.Quit 1
End If
On Error GoTo 0

' 尝试顺带建一个快捷方式（失败不影响，exe 已经在桌面了）
On Error Resume Next
Dim lnk
Set lnk = shell.CreateShortcut(desktopDir & "\RepoPulse 快捷方式.lnk")
lnk.TargetPath = dstExe
lnk.WorkingDirectory = desktopDir
lnk.Description = "RepoPulse 仓库实时监听平台"
lnk.IconLocation = rootDir & "\desktop\app.ico,0"
lnk.Save
On Error GoTo 0

MsgBox "完成！桌面上已经有了 RepoPulse.exe（图标是 RepoPulse logo）。" & vbCrLf & vbCrLf & _
       "以后双击它就能启动应用，不需要再跑这个脚本。" & vbCrLf & vbCrLf & _
       "提示：如果移动了项目文件夹，请重新运行一次本脚本。", 64, "RepoPulse 安装完成"
