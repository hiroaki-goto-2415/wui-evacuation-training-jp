import { defineConfig } from 'vitest/config';

export default defineConfig({
  // GitHub Pages のサブパス配信に対応するため相対パスで出力する
  base: './',
  test: {
    include: ['tests/**/*.test.ts'],
    // シミュレーションを丸ごと回すテストは 1 件 4 秒前後かかり、PC や CI が混むと既定の 5 秒を超えるため
    testTimeout: 30_000,
  },
});
