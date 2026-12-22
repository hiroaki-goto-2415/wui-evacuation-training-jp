import { defineConfig } from 'vitest/config';

export default defineConfig({
  // GitHub Pages のサブパス配信に対応するため相対パスで出力する
  base: './',
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
