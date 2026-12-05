' 在桌面创建 RepoPulse 快捷方式（双击本文件即可；悬停图标即应用）
Option Explicit

Dim fso, shell, rootDir, desktopDir, lnkPath
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

rootDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
desktopDir = shell.SpecialFolders("Desktop")
lnkPath = desktopDir & "\RepoPulse.lnk"

Dim lnk
Set lnk = shell.CreateShortcut(lnkPath)
lnk.TargetPath = rootDir & "\desktop\RepoPulse.vbs"
lnk.WorkingDirectory = rootDir & "\desktop"
lnk.Description = "RepoPulse 仓库实时监听平台"
lnk.IconLocation = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe,0"
lnk.Save

MsgBox "桌面快捷方式已创建：" & vbCrLf & lnkPath & vbCrLf & vbCrLf & "以后双击桌面图标即可启动 RepoPulse。", 64, "RepoPulse 安装完成"
