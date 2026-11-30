import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { logger } from '../log/logger';
import { theme } from './theme';

/**
 * 兜底错误边界。
 *
 * 起因：release 包没有 LogBox，React 树渲染期抛异常时整屏就是纯黑，
 * 用户只能看到「卡住」，我们只能靠 hilog 捞。有这层之后，任何渲染异常
 * 都会在屏幕上直接显示错误原文 + 组件栈，同时写进日志文件。
 *
 * 只捕渲染期异常（render / 生命周期 / 子组件构造），异步回调里抛的错
 * 由 logger 的全局钩子负责，覆盖面已经够用。
 */

interface Props {
  children: React.ReactNode;
}

interface State {
  error: Error | null;
  stack: string;
}

export default class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, stack: '' };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const stack = (info.componentStack ?? '').trim();
    this.setState({ stack });
    try {
      logger.e('UI', `渲染崩溃: ${error.message}`);
      if (error.stack) {
        logger.e('UI', `调用栈: ${error.stack.split('\n').slice(0, 8).join(' | ')}`);
      }
      if (stack) {
        logger.e('UI', `组件栈: ${stack.replace(/\n+/g, ' | ')}`);
      }
    } catch (e) {
      // 记日志本身失败时不能再抛，否则又会把边界自己打穿
    }
  }

  render(): React.ReactNode {
    const { error, stack } = this.state;
    if (!error) {
      return this.props.children;
    }
    const detail = error.stack ? error.stack.split('\n').slice(0, 12).join('\n') : '';
    return (
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.body}>
          <Text style={styles.title}>界面崩溃</Text>
          <Text style={styles.subtitle}>
            这段错误已经写进日志文件，可到「日志」页或 hilog 里按 UI 标签查。
          </Text>

          <Text style={styles.label}>错误</Text>
          <View style={styles.card}>
            <Text style={styles.mono} selectable>
              {error.message || String(error)}
            </Text>
          </View>

          {detail ? (
            <>
              <Text style={styles.label}>调用栈</Text>
              <View style={styles.card}>
                <Text style={styles.mono} selectable>
                  {detail}
                </Text>
              </View>
            </>
          ) : null}

          {stack ? (
            <>
              <Text style={styles.label}>组件栈</Text>
              <View style={styles.card}>
                <Text style={styles.mono} selectable>
                  {stack.trim()}
                </Text>
              </View>
            </>
          ) : null}

          <Pressable
            onPress={() => this.setState({ error: null, stack: '' })}
            style={styles.btn}>
            <Text style={styles.btnText}>重试渲染</Text>
          </Pressable>
        </ScrollView>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg, paddingTop: 38 },
  body: { paddingHorizontal: 16, paddingBottom: 40 },
  title: { fontSize: 19, fontWeight: '700', color: theme.error },
  subtitle: { fontSize: 11.5, lineHeight: 17, color: theme.dim2, marginTop: 6 },
  label: { fontSize: 12, fontWeight: '700', color: theme.dim2, marginTop: 14, marginBottom: 6 },
  card: {
    backgroundColor: theme.card,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 11,
  },
  mono: { fontSize: 11, lineHeight: 16, color: theme.text },
  btn: {
    marginTop: 18,
    backgroundColor: theme.primary,
    borderRadius: 8,
    paddingVertical: 11,
    alignItems: 'center',
  },
  btnText: { fontSize: 14, fontWeight: '700', color: '#04120A' },
});
