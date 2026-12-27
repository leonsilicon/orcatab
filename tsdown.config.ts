import { defineConfig, type UserConfig } from "tsdown";

const config: UserConfig = defineConfig({
  entry: ["src/cli.ts", "src/index.ts"],
  target: "node22",
  fixedExtension: false,
  dts: true,
});
export default config;
