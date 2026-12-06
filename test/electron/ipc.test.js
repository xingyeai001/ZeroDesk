// 整个应用的 IPC 全链路测试。
//
// 在隔离环境里启动真正的应用（userData 和桌面都指向临时目录），借开发期调试钩子
// WIDGET_SHOT_JS_FILE 在界面里依次调用 window.api.*，再核对返回值、桌面目录和配置文件。
//
// 为了不往用户的回收站里丢东西，这里的配置把"加完软件后清理桌面"关掉了；
// 所以"清理时会不会误收原件"那条逻辑由 test/unit/adopt.test.js 覆盖，不在这里测。
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const electronExe = require('electron');
const repoRoot = path.join(__dirname, '..', '..');

function runOnce(seed) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-ipc-'));
  const ud = path.join(root, 'ud');
  const desktop = path.join(root, 'desktop');
  fs.mkdirSync(ud);
  fs.mkdirSync(desktop);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  // 桌面样本：一个普通快捷方式、一个网页快捷方式，外加一个"读不了的快捷方式"（用目录冒充）
  const good = path.join(desktop, 'Good.lnk');
  const cli = spawnSync(electronExe, [repoRoot, '--write-lnk', good, 'C:\\Windows\\System32\\notepad.exe', '', '-', 'C:\\Windows'], { env, encoding: 'utf8', timeout: 60000 });
  const page = path.join(desktop, 'page.url');
  fs.writeFileSync(page, '[InternetShortcut]\r\nURL=https://example.invalid\r\n');
  const bad = path.join(desktop, 'Bad.lnk');
  fs.mkdirSync(bad);

  // 预置数据：不传就按"刚装好"的状态启动，走一遍增删改；传了就按预置配置启动，只做只读检查
  const seeded = seed ? seed({ root, ud, desktop, good, page, bad }) : null;
  fs.writeFileSync(path.join(ud, 'config.json'), JSON.stringify(seeded ? seeded.config : { cleanDesktopOnAdd: false }));

  // 界面里跑的脚本：一步步调用接口，把每一步的结果收进一个对象
  const script = seeded ? seeded.script : `
(async () => {
  const R = {};
  const step = async (k, fn) => { try { R[k] = await fn(); } catch (e) { R[k] = { error: String((e && e.message) || e) }; } };
  const api = window.api;
  const P = ${JSON.stringify({ good, page, bad })};
  const group = (st) => st.groups.find((x) => x.id === gid);
  const names = (st) => group(st).apps.map((a) => a.name);
  let gid = '';

  await step('first', async () => {
    const s = await api.getState();
    return { n: s.groups.length, name: s.groups[0] && s.groups[0].name, entryMode: s.settings.entryMode };
  });
  await step('create', async () => {
    const r = await api.createGroup('工作', '');
    gid = r.state && r.state.groups.find((g) => g.name === '工作').id;
    return { ok: r.ok, n: r.state.groups.length, current: r.state.currentGroupId === gid };
  });
  await step('dupGroup', async () => {
    const r = await api.createGroup('工作', '');
    return { ok: r.ok, msg: r.msg };
  });
  await step('add', async () => {
    const r = await api.addPaths(gid, [P.good, P.page], -1);
    return { ok: r.ok, added: r.added, warn: r.warn, names: names(r.state),
             restore: group(r.state).apps.map((a) => a.exists && a.canRestore) };
  });
  await step('dupAdd', async () => {
    const r = await api.addPaths(gid, [P.good], -1);
    return { added: r.added, names: names(r.state) };
  });
  await step('addBad', async () => {
    const r = await api.addPaths(gid, [P.bad], -1);
    return { added: r.added, warn: r.warn, names: names(r.state) };
  });
  await step('reorder', async () => {
    const r = await api.reorder(gid, 0, 2);
    return names(r.state);
  });
  await step('badReorder', async () => {
    const r = await api.reorder(gid, 0, 99);
    return { ok: r.ok, msg: r.msg };
  });
  await step('rename', async () => {
    const r = await api.renameGroup(gid, '工作区');
    return { ok: r.ok, name: group(r.state).name };
  });
  await step('switch', async () => {
    const accepted = await api.switchGroup(gid);
    const s = await api.getState();
    return { accepted, current: s.currentGroupId === gid };
  });
  await step('settings', async () => {
    const a = await api.saveSettings({ iconSize: 'l' });
    const b = await api.saveSettings({ iconSize: '不是合法取值' });
    const c = await api.saveSettings({ theme: 'dark' });
    return { size: a.state.settings.iconSize, kept: b.state.settings.iconSize, theme: c.state.settings.theme };
  });
  await step('guard', async () => {
    const rename = await api.renameGroup('', '空编号');
    const add = await api.addPaths(gid, [], -1);
    const reorder = await api.reorder(gid, '不是数字', 0);
    const settings = await api.saveSettings({ theme: '不是合法主题', iconSize: 'l' });
    return { rename, add, reorder, theme: settings.state.settings.theme, size: settings.state.settings.iconSize };
  });
  await step('launchUnknown', async () => {
    const r = await api.launch('C:\\\\Windows\\\\System32\\\\cmd.exe');
    return { ok: r.ok, msg: r.msg };
  });
  await step('putBack', async () => {
    const s = await api.getState();
    const target = group(s).apps.find((a) => a.name === 'page');
    const r = await api.appToDesktop(gid, target.path);
    return { ok: r.ok, existed: r.existed };
  });
  await step('groupBack', async () => api.groupToDesktop(gid));
  await step('remove', async () => {
    const s = await api.getState();
    const target = group(s).apps.find((a) => a.name === 'page');
    const r = await api.removeApp(gid, target.path);
    return { ok: r.ok, names: names(r.state) };
  });
  await step('delete', async () => {
    const r = await api.deleteGroup(gid, false, true);
    return { ok: r.ok, n: r.state.groups.length, restored: r.restored, kept: r.kept };
  });
  await step('mainLnk', async () => {
    const r = await api.restoreMainLnk();
    return { ok: r.ok, path: r.path };
  });
  await step('icons', async () => {
    const r = await api.refreshIcons();
    return { ok: r.ok };
  });
  return JSON.stringify(R);
})()
`;
  const scriptFile = path.join(root, 'in-page.js');
  fs.writeFileSync(scriptFile, script);

  const run = spawnSync(electronExe, ['.'], {
    cwd: repoRoot,
    env: {
      ...env,
      DL_USERDATA: ud,
      DL_DESKTOP: desktop,
      WIDGET_SHOT: path.join(root, 'shot.png'),
      WIDGET_SHOT_DELAY: '300',
      WIDGET_SHOT_JS_FILE: scriptFile
    },
    timeout: 90000,
    encoding: 'utf8'
  });

  // 调试钩子把界面脚本的返回值打成一行 [test] {…}
  let steps = null;
  const m = /\[test\] (\{.*\})\s*$/m.exec(run.stdout || '');
  if (m) { try { steps = JSON.parse(m[1]); } catch (e) { /* 保持 null */ } }

  const after = { desktop: [], groups: -1 };
  try { after.desktop = fs.readdirSync(desktop).sort(); } catch (e) { /* 下面断言 */ }
  try { after.groups = JSON.parse(fs.readFileSync(path.join(ud, 'config.json'), 'utf8')).groups.length; } catch (e) { /* 保持 -1 */ }

  const detail = [`退出码 ${run.status}`, run.stdout && run.stdout.slice(-2500), run.stderr && run.stderr.slice(-2500)]
    .filter(Boolean).join('\n');
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { /* 留着也无妨 */ }
  return { steps, after, cliOk: /WRITE-LNK-OK/.test(cli.stdout || ''), detail };
}

const first = runOnce();

// 第二轮：预置好数据再启动，验证搜索、键盘操作和"全部放回桌面"（它们读的是界面
// 自己那份状态，所以必须让界面从一开始就带着数据）
const second = runOnce(({ ud, desktop, page, good }) => {
  // 一条"从桌面收来"的快捷方式：副本在收纳目录里，桌面原件已经没了
  const shDir = path.join(ud, 'shortcuts');
  fs.mkdirSync(shDir, { recursive: true });
  const copy = path.join(shDir, 'fromdesktop.url');
  fs.writeFileSync(copy, '[InternetShortcut]\r\nURL=https://fromdesk.example\r\n');
  return {
    config: {
      inited: true,
      groups: [{
        id: 'g1',
        name: '我的软件',
        apps: [
          { name: 'Page', path: page, orig: '', fromDesktop: false },
          { name: 'Good', path: good, orig: '', fromDesktop: false },
          { name: '来自桌面', path: copy, orig: path.join(desktop, '来自桌面.url'), fromDesktop: true }
        ]
      }]
    },
    script: `
(async () => {
  const R = {};
  const step = async (k, fn) => { try { R[k] = await fn(); } catch (e) { R[k] = { error: String((e && e.message) || e) }; } };
  const box = document.querySelector('#search');
  const type = (v) => { box.value = v; box.dispatchEvent(new Event('input', { bubbles: true })); };
  const names = () => [...document.querySelectorAll('#grid .app-item .app-name')].map((n) => n.textContent);
  const selIdx = () => [...document.querySelectorAll('#grid .app-item')].findIndex((n) => n.classList.contains('selected'));

  await step('groupView', () => ({ names: names(), head: !document.querySelector('#groupHead').classList.contains('hidden') }));
  await step('hit', () => {
    type('pag');
    return {
      hits: names(),
      badge: document.querySelector('#grid .app-group').textContent,
      sel: selIdx(),
      headHidden: document.querySelector('#groupHead').classList.contains('hidden'),
      draggable: document.querySelector('#grid .app-item').draggable
    };
  });
  await step('clear', () => { type(''); return { names: names() }; });
  await step('keys', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const down = selIdx();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    const up = selIdx();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return { down, up, afterEsc: selIdx() };
  });
  await step('none', () => {
    type('zzz');
    const msg = document.querySelector('#statusText').textContent;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return { msg, cleaned: box.value + '|' + names().length };
  });
  await step('ime', () => {
    // 直接打字（非输入框有焦点）应该把字送进搜索框并开始搜索
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
    return { value: box.value, hits: names() };
  });
  await step('allBack', async () => apiAllBack());
  return JSON.stringify(R);

  async function apiAllBack() {
    const r = await window.api.allToDesktop();
    return r;
  }
})()
`
  };
});

describe('IPC 全链路（隔离启动整个应用）', { skip: process.platform !== 'win32' }, () => {
  const S = first.steps || {};
  const val = (k) => S[k];
  const need = (k, want, what) => {
    it(k + '：' + (what || JSON.stringify(want)), () => {
      assert.ok(first.cliOk, '造桌面样本用的 --write-lnk 没有成功');
      assert.ok(first.steps, `没有拿到界面脚本的结果。\n${first.detail}`);
      assert.ok(!val(k) || !val(k).error, `这一步抛错了：${val(k) && val(k).error}`);
      assert.deepEqual(val(k), want);
    });
  };

  need('first', { n: 1, name: '我的软件', entryMode: 'single' }, '首次启动自带一个分区，单入口模式');
  need('create', { ok: true, n: 2, current: true }, '新建分区并自动切过去');
  need('dupGroup', { ok: false, msg: '已经有叫「工作」的分区了' }, '重名分区被拒绝');
  need('add', {
    ok: true, added: 2, warn: '', names: ['Good', 'page'], restore: [true, true]
  }, '拖入快捷方式和网页快捷方式');
  need('dupAdd', { added: 0, names: ['Good', 'page'] }, '同一个软件再拖一次不会重复');
  need('addBad', {
    added: 1, warn: '有 1 个快捷方式没能存下副本，程序会直接指向原文件（原文件已保留，没有收走）。', names: ['Good', 'page', 'Bad']
  }, '收编失败时会明确告诉用户');
  need('reorder', ['page', 'Bad', 'Good'], '拖动排序');
  need('badReorder', { ok: false, msg: '位置无效' }, '越界的排序位置被拒绝');
  need('rename', { ok: true, name: '工作区' }, '分区改名');
  need('switch', { accepted: true, current: true }, '切换分区');
  need('settings', { size: 'l', kept: 'l', theme: 'dark' }, '设置：合法的生效，非法的被忽略');
  need('guard', {
    rename: { ok: false, msg: '参数不合法' },
    add: { ok: false, msg: '参数不合法' },
    reorder: { ok: false, msg: '参数不合法' },
    theme: 'dark',
    size: 'l'
  }, '参数不合法的调用被拒绝，设置里的非法取值被忽略');
  need('launchUnknown', { ok: false, msg: '这个路径不在任何分区里，已拒绝启动' }, '没登记过的程序不能借它启动');
  need('putBack', { ok: true, existed: true }, '放回桌面：桌面已有同样的一份就不重复写');
  need('remove', { ok: true, names: ['Bad', 'Good'] }, '从分区移除');
  need('delete', { ok: true, n: 1, restored: 1, kept: 1 }, '删除分区：能放回的放回，放不回去的记账');
  it('mainLnk：重建桌面主入口', () => {
    assert.ok(first.steps, `没有拿到界面脚本的结果。\n${first.detail}`);
    assert.equal(val('mainLnk').ok, true);
    assert.equal(path.basename(val('mainLnk').path), 'Zero Desk.lnk');
  });
  need('icons', { ok: true }, '重新抓取图标');

  it('跑完之后：桌面上的原件一个没少，主入口在，配置落盘', () => {
    assert.deepEqual(first.after.desktop, ['Bad.lnk', 'Good.lnk', 'Zero Desk.lnk', 'page.url']);
    assert.equal(first.after.groups, 1);
  });
});

describe('搜索与键盘操作（预置数据后启动）', { skip: process.platform !== 'win32' }, () => {
  const S = second.steps || {};
  const need = (k, want, what) => {
    it(what || k, () => {
      assert.ok(second.steps, `没有拿到界面脚本的结果。\n${second.detail}`);
      assert.ok(!S[k] || !S[k].error, `这一步抛错了：${S[k] && S[k].error}`);
      assert.deepEqual(S[k], want);
    });
  };

  need('groupView', { names: ['Page', 'Good', '来自桌面'], head: true }, '启动后显示当前分区的软件');
  need('hit', { hits: ['Page'], badge: '我的软件', sel: 0, headHidden: true, draggable: false },
    '打字即跨分区搜索，首条自动选中，结果不能拖出');
  need('clear', { names: ['Page', 'Good', '来自桌面'] }, '清空搜索词回到分区视图');
  need('keys', { down: 0, up: 2, afterEsc: -1 }, '方向键选择与循环，Esc 取消选中');
  need('none', { msg: '没有名字包含「zzz」的软件 · Esc 退出搜索', cleaned: '|3' },
    '没有结果时说清楚，Esc 清空搜索');
  need('ime', { value: 'g', hits: ['Good', 'Page'] }, '不在输入框里直接打字就开始搜索');
  need('allBack', { ok: true, added: 1, existed: 0, fail: 0, skipped: 2 },
    '全部放回桌面：只还"从桌面收来"的那份，其余跳过');
  it('全部放回之后，桌面上真的多回了那份快捷方式', () => {
    assert.ok(second.after.desktop.includes('来自桌面.url'), `桌面内容是：${JSON.stringify(second.after.desktop)}`);
  });
});
