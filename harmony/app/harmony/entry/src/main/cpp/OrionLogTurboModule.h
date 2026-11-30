/**
 * OrionLog 的完整 C++ 壳：在 ArkTSTurboModule 之上补方法表。
 *
 * 为什么需要这一层：
 * ArkTSTurboModule 只负责把 ArkTS 实例抓成 napi ref，它自己不带方法表。
 * 基类 facebook::react::TurboModule::create() 的查找顺序是 methodMap_ →
 * eventEmitterMap_ → 返回 undefined，不会「有方法就反射出来」。
 *
 * 结果就是 harmony.6 的现象：JS 侧 get('OrionLog') 拿到 object（ok），
 * 但 typeof mod.append === 'undefined'，一调就崩 —— 对象是空壳。
 * codegen 生成的 Native*.h 都是靠构造时往 methodMap_ 里塞 MethodMetadata 解决的，
 * 手写模块照做即可，invoker 直接转发到 ArkTS 实例。
 */

#pragma once

#include <string>
#include <utility>

#include "RNOH/ArkTSTurboModule.h"

namespace rnoh {

class OrionLogTurboModule : public ArkTSTurboModule {
 public:
  OrionLogTurboModule(Context ctx, std::string name)
      : ArkTSTurboModule(std::move(ctx), std::move(name)) {
    // 参数个数只作 JSI 的 hint，不参与校验；名字必须与 ArkTS 侧方法名逐字一致。
    methodMap_["append"] = MethodMetadata{1, ARK_METHOD_CALLER(append)};
    methodMap_["log"] = MethodMetadata{3, ARK_METHOD_CALLER(log)};
    methodMap_["readAll"] = MethodMetadata{0, ARK_METHOD_CALLER(readAll)};
    methodMap_["clear"] = MethodMetadata{0, ARK_METHOD_CALLER(clear)};
    methodMap_["getInfo"] = MethodMetadata{0, ARK_METHOD_CALLER(getInfo)};
    methodMap_["copyText"] = MethodMetadata{1, ARK_METHOD_CALLER(copyText)};
  }
};

} // namespace rnoh
