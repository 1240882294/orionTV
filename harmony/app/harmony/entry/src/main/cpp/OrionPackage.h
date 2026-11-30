/**
 * 给纯 ArkTS 的 TurboModule 补一层 C++ 壳。
 *
 * RNOH 0.82 的 TurboModuleFactory::create 是四步：
 *   1. findArkTSTurboModuleThread  → 问 ArkTS provider.hasModule，确定模块在哪个线程
 *   2. maybeGetArkTsTurboModuleInstanceRef → hasModule 为真就 getModule，把实例抓成 napi ref
 *   3. delegateCreatingTurboModule → 遍历 C++ delegate，造出 C++ 侧的 TurboModule
 *   4. 若 1/2 成功、3 返回空 → 直接抛
 *      "Couldn't find Turbo Module on the ArkTs side, name: 'xxx'"
 *      （注释原文：ArkTS module was created, but CPP module was not found）
 *
 * 所以只在 ArkTS 侧注册是不够的：C++ 侧必须有一个包装类接住它。
 * 纯 ArkTS 模块用 ArkTSTurboModule 这个通用壳即可 ——
 * core 包里的 KeyboardObserver 就是这么做的（其余模块都有各自的 C++ 实现）。
 *
 * harmony.5 的读数是 has=39 / new=1：ArkTS 侧全绿、实例也被取走了，
 * 卡在第 3 步返回空，抛的正是上面那句。这个文件补的就是第 3 步。
 */

#pragma once

#include <memory>
#include <string>

#include "RNOH/Package.h"
#include "RNOH/TurboModuleFactory.h"
#include "RNOH/ArkTSTurboModule.h"
#include "OrionLogTurboModule.h"
#include "OrionPlayerTurboModule.h"
#include "OrionStoreTurboModule.h"

namespace rnoh {

class OrionTurboModuleFactoryDelegate : public TurboModuleFactoryDelegate {
 public:
  SharedTurboModule createTurboModule(Context ctx, const std::string& name) const override {
    if (name == "OrionLog") {
      // 必须是带方法表的子类。裸 ArkTSTurboModule 能拿到对象，但所有方法都是 undefined。
      return std::make_shared<OrionLogTurboModule>(ctx, name);
    }
    if (name == "OrionPlayer") {
      return std::make_shared<OrionPlayerTurboModule>(ctx, name);
    }
    if (name == "OrionStore") {
      return std::make_shared<OrionStoreTurboModule>(ctx, name);
    }
    return nullptr;
  }
};

class OrionPackage final : public Package {
 public:
  explicit OrionPackage(Package::Context ctx) : Package(ctx) {}

  std::unique_ptr<TurboModuleFactoryDelegate> createTurboModuleFactoryDelegate() override {
    return std::make_unique<OrionTurboModuleFactoryDelegate>();
  }
};

} // namespace rnoh
