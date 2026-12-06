#!/usr/bin/env node
// 生成可直接粘贴到 MCP 客户端的配置，路径按本机实际位置自动填好
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MCP = path.join(ROOT, 'src', 'mcp.js');
const NODE = process.execPath;

const config = {
  mcpServers: {
    'internet-radar': {
      command: NODE,
      args: [MCP],
      env: {}
    }
  }
};

const json = JSON.stringify(config, null, 2);

console.log('');
console.log('  ◉ 互联网雷达 · MCP 配置生成');
console.log('  ────────────────────────────────────────');
console.log('');
console.log('  本机路径已自动填好，复制下面整段粘贴到 MCP 客户端：');
console.log('');
console.log(json);
console.log('');
console.log('  ────────────────────────────────────────');
console.log('  常见客户端位置：');
console.log('    · Claude Desktop : %APPDATA%\\Claude\\claude_desktop_config.json');
console.log('    · Cursor         : 设置 → MCP Servers');
console.log('    · DSH / Harness  : 设置 → 插件 → MCP');
console.log('');
console.log('  填完重启客户端，应该能看到 13 个工具：');
console.log('    检索：radar_search  radar_search_all  radar_item  radar_editions  radar_modules');
console.log('    采集：radar_collect  radar_freshness  radar_ai_status  radar_keyword_hints');
console.log('    发现：radar_discover');
console.log('    安装：radar_install_plan  radar_install  radar_installed');
console.log('');

// 顺手写一份到 config/mcp.json，方便用户直接抄
try {
  fs.writeFileSync(path.join(ROOT, 'config', 'mcp.json'), json + '\n', 'utf8');
  console.log('  已同步写入 config/mcp.json');
  console.log('');
} catch (e) { /* 只读环境忽略 */ }
