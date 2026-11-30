/**
 * OrionStore 的 C++ 壳：Preferences 键值存储的桥。
 *
 * 为什么需要它：鸿蒙端没有 AsyncStorage 的现成适配，而「复用服务端」这条路
 * 必须在本机记住服务器地址、账号和会话 —— 否则每次冷启动都要重新填。
 * 存储落在 ArkTS 侧（@kit.ArkData 的 Preferences），C++ 这层只登记方法表，
 * 与 OrionLog 完全同构：裸 ArkTSTurboModule 不带 methodMap_，会得到空壳。
 */

#pragma once

#include <string>
#include <utility>

#include "RNOH/ArkTSTurboModule.h"

namespace rnoh {

class OrionStoreTurboModule : public ArkTSTurboModule {
 public:
  OrionStoreTurboModule(Context ctx, std::string name)
      : ArkTSTurboModule(std::move(ctx), std::move(name)) {
    // 名字必须与 ArkTS 侧方法名逐字一致（ARK_METHOD_CALLER 用 #name 转字符串）
    methodMap_["get"] = MethodMetadata{1, ARK_METHOD_CALLER(get)};
    methodMap_["set"] = MethodMetadata{2, ARK_METHOD_CALLER(set)};
    methodMap_["remove"] = MethodMetadata{1, ARK_METHOD_CALLER(remove)};
    methodMap_["clear"] = MethodMetadata{0, ARK_METHOD_CALLER(clear)};
    methodMap_["keys"] = MethodMetadata{0, ARK_METHOD_CALLER(keys)};
    methodMap_["info"] = MethodMetadata{0, ARK_METHOD_CALLER(info)};
  }
};

} // namespace rnoh
