// 渲染进程崩溃时的现场快照：只在崩溃路径里调用一次，结果写进 main.log。
//
// 为什么要有：白屏这件事排查时最难的不是"崩了"，而是"崩的时候这台机器上有什么"。
// 上一次只能靠人问、靠猜（卡巴斯基 + 内核隔离是事后才想到的）。现在把这些直接落进日志，
// 用户下次把 main.log 里的 [diag] 行贴出来就够了。
//
// 全部是只读查询；任何一步失败都不能影响日志之外的任何事，所以整体包在 try 里。

const { app } = require('electron');
const os = require('os');
const { spawnSync } = require('child_process');

function run(cmd, args) {
  try {
    const r = spawnSync(cmd, args, { timeout: 4000, windowsHide: true, encoding: 'utf8' });
    const text = `${r.stdout || ''}${r.stderr || ''}`.trim();
    return text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 6).join(' | ');
  } catch (e) {
    return '读取失败：' + e.message;
  }
}

/** 把当前机器的关键环境写进日志 */
function logEnvSnapshot() {
  try {
    console.error('[diag] 系统 =', `${os.platform()} ${os.release()}${os.version ? ' / ' + os.version() : ''}`);
    console.error('[diag] 程序 =', `v${app.getVersion()} 打包=${app.isPackaged}`, process.execPath);
    console.error('[diag] 运行时 =', `Electron ${process.versions.electron} / Chromium ${process.versions.chrome} / Node ${process.versions.node}`);
    console.error('[diag] 距离上次启动 =', `${Math.round((process.uptime() * 1000))}ms`);

    // 内核隔离（HVCI）：沙箱渲染进程和它的冲突是已知的常见组合
    const hvci = run('reg', [
      'query',
      'HKLM\\SYSTEM\\CurrentControlSet\\Control\\DeviceGuard\\Scenarios\\HypervisorEnforcedCodeIntegrity',
      '/v', 'Enabled'
    ]);
    console.error('[diag] 内核隔离 HVCI =', hvci || '（没有读到，可能未启用）');

    // 已注册的杀毒软件（SecurityCenter2 是只读查询，不需要管理员）
    const av = run('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | ForEach-Object { $_.displayName }'
    ]);
    console.error('[diag] 杀毒软件 =', av || '（没有读到）');

    // 常见安全软件的进程是否在跑（注入到渲染进程的嫌疑对象）
    const procs = run('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-Process -Name avp,avpui,msmpeng,KslDskLsp -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }"
    ]);
    console.error('[diag] 安全软件进程 =', procs || '（没有在跑）');
  } catch (e) {
    // 快照本身失败也不能影响崩溃处理
    console.error('[diag] 现场快照失败:', e && e.message);
  }
}

module.exports = { logEnvSnapshot };