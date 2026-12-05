// RepoPulse 桌面应用入口：加载本地面板并与核心服务协同
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    repopulse_lib::run();
}
