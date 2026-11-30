import type { RNPackageContext, RNOHPackage } from '@rnoh/react-native-openharmony';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { createRNOHPackages as createRNOHPackagesAutolinking } from './RNOHPackagesFactory'
import { OrionLogPackage } from './packages/OrionLogPackage'
import { Diag } from './diag/Diag'

const DOMAIN: number = 0x0A11;
const TAG: string = 'PkgReg';

export function getRNOHPackages(ctx: RNPackageContext): RNOHPackage[] {
  Diag.s.pkgCalls += 1;
  const autolinked = createRNOHPackagesAutolinking(ctx);
  const packages = [...autolinked, new OrionLogPackage(ctx)];
  Diag.s.pkgCount = packages.length;
  // 这行能在 hdc hilog 里证明「自定义包确实被塞进 RNInstance」，
  // 排查 TurboModule 未注册时先看它有没有打出来。
  hilog.info(DOMAIN, TAG,
    'getRNOHPackages: autolink=' + autolinked.length + ' total=' + packages.length);
  return packages;
}
