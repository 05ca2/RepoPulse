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
lnk.TargetPath = rootDir & "\desktop\RepoPulse.exe"
lnk.WorkingDirectory = rootDir & "\desktop"
lnk.Description = "RepoPulse 仓库实时监听平台"
' 图标用 RepoPulse 自己的图标（app.ico 已编进 exe，显式指定确保任务栏/快捷方式都显示 logo）
lnk.IconLocation = rootDir & "\desktop\app.ico,0"
lnk.Save

MsgBox "桌面快捷方式已创建：" & vbCrLf & lnkPath & vbCrLf & vbCrLf & "以后双击桌面图标（RepoPulse logo）即可启动。", 64, "RepoPulse 安装完成"
