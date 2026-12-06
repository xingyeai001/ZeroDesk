// 各模块共用的小函数。

const path = require('path');

function samePath(a, b) {
  return !!a && !!b && path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
}

module.exports = {
  samePath,
};
