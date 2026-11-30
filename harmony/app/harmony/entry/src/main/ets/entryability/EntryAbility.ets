/**
 * Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import {RNAbility} from '@rnoh/react-native-openharmony';

export default class EntryAbility extends RNAbility {
  override getPagePath() {
    return 'pages/Index';
  }

  // 自检版不再启用 RNOH Worker 线程：
  // 之前这里返回了 worker 脚本地址，C++ 会先到 Worker 的 TurboModule 表里找模块，
  // 找不到再到 UI 线程找。我们没有 AnyThread 模块，用不上 Worker，
  // 少一条查找路径，排查「模块未注册」时变量更少。
}
