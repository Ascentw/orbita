# Mede só a árvore do processo do ensaio e o que ainda roda de dentro da pasta dele.
param([int]$Id, [string]$Base, [string]$Acao = 'medir')
if ($Acao -ne 'medir') {
  Add-Type @'
using System; using System.Runtime.InteropServices;
public static class J {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  // O app tem outra janela, interna e minúscula. MainWindowHandle às vezes devolve essa.
  public static IntPtr Of(uint id) {
    IntPtr h = IntPtr.Zero; uint p;
    while ((h = FindWindowEx(IntPtr.Zero, h, "Window Class", null)) != IntPtr.Zero) { GetWindowThreadProcessId(h, out p); if (p == id) return h; }
    throw new Exception("janela do app não encontrada");
  }
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
}
'@
  $h = [J]::Of($Id)
  # 7 minimiza e 4 restaura, os dois sem tirar o foco de quem está usando o PC.
  if ($Acao -eq 'minimizar') { [void][J]::ShowWindowAsync($h, 7) }
  if ($Acao -eq 'restaurar') { [void][J]::ShowWindowAsync($h, 4) }
  if ($Acao -eq 'fechar') { [void][J]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }
  Start-Sleep -Milliseconds 600
  if ($Acao -ne 'fechar') { [J]::IsIconic($h) }
  exit
}
$all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine
$tree = @{}; if ($Id) { $tree[$Id] = 1 }
do { $n = $tree.Count; foreach ($p in $all) { if ($tree[[int]$p.ParentProcessId]) { $tree[[int]$p.ProcessId] = 1 } } } while ($tree.Count -gt $n)
$mine = $all | Where-Object { $tree[[int]$_.ProcessId] -or "$($_.ExecutablePath) $($_.CommandLine)".Contains($Base) } | Where-Object { $_.ProcessId -ne $PID }
$app = if ($Id) { Get-Process -Id $Id -ErrorAction SilentlyContinue }
$web = @($mine | Where-Object Name -eq 'msedgewebview2.exe')
$mb = { param($l) $s = 0; foreach ($p in $l) { $q = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; if ($q) { $s += $q.PrivateMemorySize64 } }; [math]::Round($s / 1MB, 1) }
@{
  app = [math]::Round($app.PrivateMemorySize64 / 1MB, 1); handles = $app.HandleCount; threads = $app.Threads.Count
  web = & $mb $web; webs = $web.Count
  clis = @($mine | Where-Object { $_.ExecutablePath -like '*\.local\bin\*' }).Count
  consoles = @($mine | Where-Object { $_.Name -in 'conhost.exe', 'OpenConsole.exe' }).Count
  cpu = [math]::Round($app.TotalProcessorTime.TotalSeconds, 1)
} | ConvertTo-Json -Compress
