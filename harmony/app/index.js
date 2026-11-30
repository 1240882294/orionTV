import React from 'react';
import { AppRegistry } from 'react-native';
import App from './src/App';
import ErrorBoundary from './src/ui/ErrorBoundary';
import { bindNative, bootstrap, logger } from './src/log/logger';
import { getNativeLog } from './src/native/OrionLog';

// 先接上原生落盘，再装 console / 异常钩子，保证启动阶段日志也能进文件
const nativeLog = getNativeLog();
bindNative(nativeLog);

bootstrap();

logger.i('BOOT', `index.js 开始执行，原生日志模块=${nativeLog ? '已连接' : '未连接'}`);

// 根组件包一层错误边界：release 包没有红屏，渲染期异常必须自己显示出来
const Root = () => React.createElement(ErrorBoundary, null, React.createElement(App));

AppRegistry.registerComponent('OrionTV', () => Root);

logger.i('BOOT', 'AppRegistry 注册完成，等待挂载');
