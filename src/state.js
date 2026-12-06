// 主进程各模块共享的运行时状态。
// win / tray 会被重新赋值，quitting 等也会跨模块读写，所以放在一个对象里传递：
// 各模块 require 到的是同一个对象，谁改了都看得见。
module.exports = {
  win: null,
  tray: null,
  quitting: false,        // true 表示这次是真的退出，不是收进托盘
  pendingGroupId: null,   // 需要显示的分区（来自 --group=）
  iconMem: {},            // path -> dataURL
  // 从"选择图片"对话框里拿到的路径白名单：renderer 不该有权让主进程去读任意磁盘文件
  pickedImages: new Set(),
  fileDataCache: new Map()   // 绝对路径 -> { mtime, mime, url }
};
