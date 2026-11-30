/**
 * OrionPlayer 的 C++ 壳：与 OrionLog 同构，只是方法表不同。
 *
 * 三个方法：play(url, headersJson) / stop() / status() -> JSON。
 * 全部同步返回，因为 ArkTS 侧只是把命令丢给 PlayerHost，
 * 真正的异步状态机在 ArkTS 内部跑，JS 通过 status() 轮询。
 */

#pragma once

#include <string>
#include <utility>

#include "RNOH/ArkTSTurboModule.h"

namespace rnoh {

class OrionPlayerTurboModule : public ArkTSTurboModule {
 public:
  OrionPlayerTurboModule(Context ctx, std::string name)
      : ArkTSTurboModule(std::move(ctx), std::move(name)) {
    // play 允许只传 url（headers 省略），argCount 只是 hint，不做校验
    methodMap_["play"] = MethodMetadata{2, ARK_METHOD_CALLER(play)};
    methodMap_["stop"] = MethodMetadata{0, ARK_METHOD_CALLER(stop)};
    methodMap_["status"] = MethodMetadata{0, ARK_METHOD_CALLER(status)};
    // 方法表到此为止 —— harmony.17 曾加过 seek/setSpeed/setQueue 三个方法，
    // 真机上点集数即闪退（一次点击要连过三次桥，其中 setQueue 最先被调用）。
    // 现在改为：队列、起始进度随 play 的 headersJson 一起带过去（见 applyMeta），
    // 进度/倍速由播放层自己的控制条在 ArkTS 内部调用，不再过桥。
    // 桥面越窄越稳：只有 play / stop / status 三条。
  }
};

} // namespace rnoh
