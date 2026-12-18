Option Explicit

Dim fso, shell, scriptDir, batPath
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
batPath = scriptDir & "\Start-App.bat"

' Mo ung dung o che do Desktop App Mode hoan toan an cua so den Command Prompt (WindowStyle = 0)
shell.Run Chr(34) & batPath & Chr(34), 0, False
