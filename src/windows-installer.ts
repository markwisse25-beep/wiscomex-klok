function sanitizeForFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9 _-]/g, '').trim() || 'Medewerker';
}

function validateHttpUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Alleen HTTP(S)-URLs zijn toegestaan');
  }
  return parsed.toString();
}

function escapeBatchValue(val: string): string {
  return val.replace(/%/g, '%%').replace(/["&|<>^]/g, '');
}

export function buildWindowsInstallCmd(opts: { employeeName: string; personalUrl: string }): string {
  const safeName = sanitizeForFileName(opts.employeeName);
  const validUrl = validateHttpUrl(opts.personalUrl);
  const batchUrl = escapeBatchValue(validUrl);
  const batchName = escapeBatchValue(safeName);

  // Standard Windows WScript.Shell (no admin rights, no PowerShell policy blocker).
  // Reads EDGE_EXE, APP_URL, SHORTCUT_BASE from process environment inside VBS to avoid quoting/escaping bugs.
  const lines = [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    `set "APP_URL=${batchUrl}"`,
    `set "SHORTCUT_BASE=Wiscomex Klok (${batchName})"`,
    'set "EDGE_EXE="',
    'if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" set "EDGE_EXE=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not defined EDGE_EXE if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" set "EDGE_EXE=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not defined EDGE_EXE if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" set "EDGE_EXE=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined EDGE_EXE if exist "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" set "EDGE_EXE=%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe"',
    '',
    'set "VBS=%TEMP%\\wiscomex_klok_%RANDOM%_%RANDOM%.vbs"',
    '> "%VBS%" echo Set WshShell = CreateObject("WScript.Shell")',
    '>> "%VBS%" echo Set Fso = CreateObject("Scripting.FileSystemObject")',
    '>> "%VBS%" echo Set Env = WshShell.Environment("PROCESS")',
    '>> "%VBS%" echo AppUrl = Env("APP_URL")',
    '>> "%VBS%" echo EdgeExe = Env("EDGE_EXE")',
    '>> "%VBS%" echo BaseName = Env("SHORTCUT_BASE")',
    '>> "%VBS%" echo For Each Folder In Array(WshShell.SpecialFolders("Desktop"), WshShell.SpecialFolders("Startup"))',
    '>> "%VBS%" echo   If Len(EdgeExe) ^> 0 And Fso.FileExists(EdgeExe) Then',
    '>> "%VBS%" echo     Set sc = WshShell.CreateShortcut(Folder ^& "\\" ^& BaseName ^& ".lnk")',
    '>> "%VBS%" echo     sc.TargetPath = EdgeExe',
    '>> "%VBS%" echo     sc.Arguments = "--app=" ^& AppUrl',
    '>> "%VBS%" echo     sc.IconLocation = EdgeExe ^& ",0"',
    '>> "%VBS%" echo     sc.Description = BaseName',
    '>> "%VBS%" echo     sc.Save',
    '>> "%VBS%" echo   Else',
    '>> "%VBS%" echo     Set sc = WshShell.CreateShortcut(Folder ^& "\\" ^& BaseName ^& ".url")',
    '>> "%VBS%" echo     sc.TargetPath = AppUrl',
    '>> "%VBS%" echo     sc.Save',
    '>> "%VBS%" echo   End If',
    '>> "%VBS%" echo Next',
    'cscript //nologo "%VBS%"',
    'set "RC=%ERRORLEVEL%"',
    'del "%VBS%" >nul 2>&1',
    'if not "%RC%"=="0" (',
    '  echo Fout bij aanmaken van snelkoppelingen (code %RC%).',
    '  pause',
    '  exit /b %RC%',
    ')',
    '',
    'echo.',
    `echo Klaar! Wiscomex Klok (${batchName}) staat nu:`,
    'echo  1. Als knop op je Bureaublad',
    'echo  2. In Windows Opstarten (opent automatisch zodra je pc aangaat)',
    'echo.',
    'if defined EDGE_EXE (',
    '  start "" "%EDGE_EXE%" --app="%APP_URL%"',
    ') else (',
    '  start "" "%APP_URL%"',
    ')',
    'pause',
    '',
  ];

  return lines.join('\r\n');
}

export function buildWindowsUninstallCmd(opts: { employeeName: string }): string {
  const safeName = sanitizeForFileName(opts.employeeName);
  const batchName = escapeBatchValue(safeName);
  const lines = [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    `set "SHORTCUT_BASE=Wiscomex Klok (${batchName})"`,
    'set "VBS=%TEMP%\\wiscomex_klok_uninst_%RANDOM%_%RANDOM%.vbs"',
    '> "%VBS%" echo Set WshShell = CreateObject("WScript.Shell")',
    '>> "%VBS%" echo Set Fso = CreateObject("Scripting.FileSystemObject")',
    '>> "%VBS%" echo BaseName = WshShell.Environment("PROCESS")("SHORTCUT_BASE")',
    '>> "%VBS%" echo For Each Folder In Array(WshShell.SpecialFolders("Desktop"), WshShell.SpecialFolders("Startup"))',
    '>> "%VBS%" echo   For Each Ext In Array(".lnk", ".url")',
    '>> "%VBS%" echo     P = Folder ^& "\\" ^& BaseName ^& Ext',
    '>> "%VBS%" echo     If Fso.FileExists(P) Then Fso.DeleteFile P, True',
    '>> "%VBS%" echo   Next',
    '>> "%VBS%" echo Next',
    'cscript //nologo "%VBS%"',
    'del "%VBS%" >nul 2>&1',
    `echo Snelkoppelingen voor Wiscomex Klok (${batchName}) verwijderd.`,
    'pause',
    '',
  ];
  return lines.join('\r\n');
}
