import { defineConfig } from "vitest/config";
export default defineConfig({test:{include:["src/**/*.test.ts"],exclude:["mygo-scatter-demo/**",".tools/**"]}});
