' Nexus: startet ein PowerShell-Skript vollstaendig ohne Fenster.
' Aufruf: wscript.exe //B run-hidden.vbs "C:\ProgramData\Nexus\watchdog.ps1"
Option Explicit

Dim sh, script, cmd
If WScript.Arguments.Count = 0 Then WScript.Quit 1
script = WScript.Arguments(0)
Set sh = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & script & """"
' 0 = Fenster verstecken, False = nicht auf Ende warten
sh.Run cmd, 0, False
