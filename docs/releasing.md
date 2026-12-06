# 构建与发布

## 安装包

| 系统 | 架构 | 文件格式 | 构建机 |
|---|---|---|---|
| Linux | x64 | `.AppImage` | Ubuntu 22.04 |
| Windows | x64 | `.exe` 安装包 | Windows |
| macOS | Apple Silicon | `.dmg` | macOS 15 ARM64 |
| macOS | Intel | `.dmg` | macOS 15 Intel |

Linux 只发布 AppImage。选择 Ubuntu 22.04 作为构建基线，以兼容提供 WebKitGTK 4.1 的常见发行版。用户下载后先赋予执行权限，例如 `chmod +x ppbrowser_0.1.0_linux-x64.AppImage`。

`src-tauri/tauri.windows.conf.json`、`tauri.macos.conf.json` 和 `tauri.linux.conf.json` 固定各自平台的默认格式；本地 `npm run package` 与 CI 使用相同的选择。

## 日常检查

`.github/workflows/desktop.yml` 在推送 `main` / `master`、创建 PR 和手动触发时运行，也供发布工作流复用。每个平台都安装系统依赖、运行前端与 Rust 测试、构建原生安装包；Windows 额外运行 Chromium 交互回归。安装包作为 GitHub Actions 运行产物保存 14 天，不写入项目源目录。

HDF5 与 zlib 静态编译。Linux 文件对话框使用 XDG Desktop Portal 后端；构建机安装 GTK / WebKitGTK、CMake 和 AppImage 打包依赖。macOS 在对应架构的机器上原生编译，避免 HDF5 跨架构配置差异。

## 发布新版本

1. 同步 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json` 和 `src-tauri/Cargo.toml` 的应用版本。运行 `npm version <版本> --no-git-tag-version` 可同步 npm 的两个文件；更新 Rust 应用版本后运行 `cargo check` 同步 `Cargo.lock`。
2. 提交并推送代码，再创建和推送对应标签。例如当前版本为 `0.1.0`：

   ```sh
   git tag v0.1.0
   git push origin v0.1.0
   ```

3. **Desktop release** 检查标签与版本，固定同一源代码提交，并调用四个平台的构建。任一构建失败时都不会发布。
4. 全部成功后，发布任务核对四份安装包，按系统和架构统一命名，生成 `SHA256SUMS.txt`，上传到草稿 Release，最后公开发布。`v0.2.0-rc.1` 这样的标签会发布为预发布版本。

自动发布使用仓库自带的 `GITHUB_TOKEN`，仅发布任务具有 `contents: write`。无需另建个人访问令牌。已公开的版本不会被覆盖；上传失败留下的草稿可以重新运行发布任务继续完成。

也可以在 Actions 中手动运行 **Desktop release**，输入已经推送的版本标签。标签所指向的提交必须包含这些工作流和发布脚本。

四个平台构建成功而发布步骤失败时，可在 `main` 上手动运行 **Desktop release**，填写原标签和原运行的 `build_run_id`，复用已有安装包。工作流核对原运行的源码提交、四个平台构建结果及产物有效期，通过后才发布。安装包仍对应原标签，汇总与发布脚本使用当前工作流的提交。

## 签名与验证范围

macOS 默认做 ad-hoc 签名，未配置 Apple 开发者证书或 notarization。Windows 安装包未配置发行证书签名；有对应证书后再加入签名配置与仓库 secrets。

本地工作流语法、版本校验、产物汇总和 Windows 构建检查不能代替 GitHub 上的 Linux / macOS 实际构建。首次推送版本标签后，应查看四个目标的构建日志，并在对应系统验证安装和启动。
