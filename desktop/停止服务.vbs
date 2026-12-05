' 停止 RepoPulse 后端服务（监听 3000/8787 的 node 进程）
Option Explicit

Dim shell
Set shell = CreateObject("WScript.Shell")
shell.Run "cmd /c for /f ""tokens=5"" %a in ('netstat -ano ^| findstr /r \:3000 \:8787') do taskkill /f /pid %a", 0, True
MsgBox "RepoPulse 后端服务已停止，应用窗口可直接关闭", 64, "RepoPulse"
