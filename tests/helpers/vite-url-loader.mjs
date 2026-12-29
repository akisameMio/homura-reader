// 统一为 Node 单测拦截 Vite 的 `?url` 静态资源导入，避免各测试文件重复挂载 registerHooks。
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) {
      return {
        url: 'data:text/javascript,export default "fake-worker.mjs"',
        shortCircuit: true
      };
    }
    return nextResolve(specifier, context);
  }
});
