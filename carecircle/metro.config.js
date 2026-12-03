const fs = require('node:fs');
const os = require('node:os');
const { getDefaultConfig } = require('expo/metro-config');

// Queue file-handle bursts cleanly on Windows/Node 24 so Metro doesn't throw EMFILE
try {
  const gracefulFs = require('graceful-fs');
  gracefulFs.gracefulify(fs);
} catch {
  /* fallback if graceful-fs unavailable */
}

const config = getDefaultConfig(__dirname);

// Keep worker fan-out modest on Windows to reduce simultaneous open file descriptors
config.maxWorkers = Math.max(1, Math.min(2, os.cpus().length));

config.resolver = config.resolver || {};
const existingBlockList = config.resolver.blockList
  ? Array.isArray(config.resolver.blockList)
    ? config.resolver.blockList
    : [config.resolver.blockList]
  : [];
config.resolver.blockList = [
  ...existingBlockList,
  /[/\\]\.git[/\\].*/,
  /[/\\]\.claude[/\\].*/,
  /[/\\]\.vscode[/\\].*/,
];

module.exports = config;
