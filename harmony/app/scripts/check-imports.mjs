/**
 * 打包前静态自检（prebundle 钩子）。
 *
 * 起因：harmony.14 里 `useEffect` 用在 App.tsx 但没写进 import，
 * babel 不管、tsc 不跑，打出来的包一启动就 ReferenceError，
 * release 无红屏 —— 表现是纯黑屏，只能靠猜。
 *
 * 这里只做一件便宜但有效的事：把「用到了某个 React Hook / 常见 RN API，
 * 但文件里既没 import 也没本地定义」找出来，直接让打包失败。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const SRC = join(ROOT, 'src');

const HOOKS = [
  'useState',
  'useEffect',
  'useLayoutEffect',
  'useRef',
  'useMemo',
  'useCallback',
  'useReducer',
  'useContext',
  'useSyncExternalStore',
  'useTransition',
  'useDeferredValue',
  'useId',
];

const RN_API = ['Platform', 'StyleSheet', 'AppRegistry'];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'node_modules') continue;
      walk(p, out);
    } else if (/\.(ts|tsx|js|jsx)$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

/** 取所有 import 语句的原文，用于判断标识符是否被引入 */
function importBlocks(code) {
  return [...code.matchAll(/import\s+([\s\S]*?)\s+from\s+['"][^'"]+['"]/g)].map((m) => m[1]);
}

function imported(code, name) {
  const blocks = importBlocks(code);
  for (const b of blocks) {
    // 具名导入 { a, b as c }
    const named = b.match(/\{([\s\S]*?)\}/);
    if (named) {
      const items = named[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop());
      if (items.includes(name)) return true;
    }
    // 命名空间导入 * as NS —— 调用处会写成 NS.xxx，不会出现裸标识符
    if (new RegExp(`\\b${name}\\b`).test(b)) return true;
  }
  return false;
}

function locallyDeclared(code, name) {
  const patterns = [
    new RegExp(`\\b(?:const|let|var|function|class)\\s+${name}\\b`),
    new RegExp(`\\b(?:const|let|var)\\s*\\{[^}]*\\b${name}\\b`),
  ];
  return patterns.some((re) => re.test(code));
}

const problems = [];

for (const file of walk(SRC).concat([join(ROOT, 'index.js')])) {
  const code = readFileSync(file, 'utf8');
  const rel = relative(ROOT, file);

  for (const name of HOOKS.concat(RN_API)) {
    // 只看「当作函数/属性直接用」的调用，跳过类型注解与字符串
    const used = new RegExp(`(^|[^.\\w])${name}\\s*[.(]`, 'm').test(code);
    if (!used) continue;
    if (imported(code, name) || locallyDeclared(code, name)) continue;
    problems.push(`${rel}: 使用了 ${name}，但没有 import，也没有本地定义`);
  }
}

if (problems.length > 0) {
  console.error('\n[precheck] 发现会直接导致运行时崩溃的问题：\n');
  for (const p of problems) console.error('  ✗ ' + p);
  console.error('\n请补 import 后再打包。\n');
  process.exit(1);
}

console.log('[precheck] 通过：无未导入的 Hook / RN API');
